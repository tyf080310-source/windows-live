using System;
using System.Collections.Generic;
using System.IO;
using System.Diagnostics;
using System.Linq;
using System.Text.RegularExpressions;
using System.Security.Cryptography;

namespace WindowsLive {
    sealed class Binary {
        public string path,fileVersion,modifiedUtc,sha256,digestStatus;
        public long bytes;
        public bool protectedApp;
    }
    static class Inventory {
        static readonly StringComparer Cmp=StringComparer.OrdinalIgnoreCase;
        public static bool Named(string path,string name) {
            return String.IsNullOrEmpty(name)||Cmp.Equals(Path.GetFileName(path),name);
        }
        static bool Protected(string path,string original,string product) {
            string stem=Path.GetFileNameWithoutExtension(path);
            return Regex.IsMatch(stem+" "+original+" "+product,@"自律|zilu(?:desktop)?|^WindowsLive\.Input\b",RegexOptions.IgnoreCase);
        }
        // No UNC, device/ADS, volume root scans or intermediate reparse points.
        static string Local(string path,bool directory) {
            if(String.IsNullOrWhiteSpace(path)||!Regex.IsMatch(path,@"^[a-zA-Z]:\\[^\\]")||path.Length>512||
                path.Substring(2).IndexOfAny(new char[]{':','/','*','?','"','<','>','|'})>=0)
                throw new Block("LOCAL_PATH_REQUIRED");
            string full=Path.GetFullPath(path).TrimEnd('\\');
            if(!Cmp.Equals(full,path.TrimEnd('\\'))||full.Length<4||Native.GetDriveType(Path.GetPathRoot(full))!=3)
                throw new Block("LOCAL_PATH_REQUIRED");
            string current=Path.GetPathRoot(full);
            FileAttributes attr=0;
            foreach(string part in full.Substring(current.Length).Split('\\')){
                if(part==""||part.EndsWith(" ")||part.EndsWith("."))throw new Block("LOCAL_PATH_REQUIRED");
                current=Path.Combine(current,part);
                attr=File.GetAttributes(current);
                if((attr&(FileAttributes.ReparsePoint|FileAttributes.Offline))!=0)throw new Block("REPARSE_OR_OFFLINE");
            }
            if(((attr&FileAttributes.Directory)!=0)!=directory)throw new Block("PATH_TYPE_MISMATCH");
            return full;
        }
        public static Binary Metadata(string path,bool hash) {
            path=Local(path,false);
            if(!path.EndsWith(".exe",StringComparison.OrdinalIgnoreCase))throw new Block("EXE_REQUIRED");
            var info=new FileInfo(path);
            var b=new Binary {path=path,fileVersion="unknown",modifiedUtc=info.LastWriteTimeUtc.ToString("o"),
                bytes=info.Length,protectedApp=Protected(path,"",""),digestStatus=hash?"unavailable":"not_requested"};
            try{
                var v=FileVersionInfo.GetVersionInfo(path);
                b.protectedApp=b.protectedApp||Protected(path,v.OriginalFilename,v.ProductName);
                if(!String.IsNullOrWhiteSpace(v.FileVersion)&&(v.FileMajorPart|v.FileMinorPart|v.FileBuildPart|v.FilePrivatePart)!=0)
                    b.fileVersion=String.Join(".",v.FileMajorPart,v.FileMinorPart,v.FileBuildPart,v.FilePrivatePart);
            }catch{b.protectedApp=true;}
            if(hash){
                if(b.bytes>536870912)b.digestStatus="size_limit";
                else using(var fs=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete,131072,FileOptions.SequentialScan))
                using(var sha=SHA256.Create()){
                    b.sha256=BitConverter.ToString(sha.ComputeHash(fs)).Replace("-","").ToLowerInvariant();
                    b.digestStatus="computed";
                }
            }
            info.Refresh();
            if(!info.Exists||b.bytes!=info.Length||b.modifiedUtc!=info.LastWriteTimeUtc.ToString("o"))throw new Block("FILE_CHANGED");
            return b;
        }
        static Binary TryMetadata(string path,bool hash) {
            try{return Metadata(path,hash);}catch{return new Binary {path=path,fileVersion="unknown",protectedApp=true,digestStatus="unavailable"};}
        }
        public static object Windows(Request q) {
            Native.NeedDesktop();
            bool minimal=String.IsNullOrEmpty(q.program)&&String.IsNullOrEmpty(q.path);
            var all=new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr h,IntPtr extra){ if(Native.IsWindowVisible(h))all.Add(h);return all.Count<2048; },IntPtr.Zero);
            var windows=new List<object>();
            var groups=new SortedDictionary<string,int>(Cmp);
            var binaries=new Dictionary<string,Binary>(Cmp);
            bool truncated=all.Count==2048;
            var self=Process.GetCurrentProcess().Id;
            foreach(var h in all) {
                Identity id;
                try{id=Native.Identify(h);}catch{continue;}
                if(id.pid==self||!Named(id.path,q.program)||(!String.IsNullOrEmpty(q.path)&&!Cmp.Equals(id.path,q.path)))continue;
                if(Native.Cloaked(h)||!Native.IsWindowVisible(h))continue;
                var program=Path.GetFileName(id.path);
                if(minimal){
                    if(Native.Owned(h))continue;
                    int n;groups.TryGetValue(program,out n); groups[program]=n+1;
                    continue;
                }
                if(windows.Count>=80){truncated=true;break;}
                Binary b;
                if(!binaries.TryGetValue(id.path,out b)){
                    b=TryMetadata(id.path,q.digest);binaries[id.path]=b;
                }
                if(!Native.IsWindow(h)||Native.Pid(h)!=id.pid)continue;
                windows.Add(new {id=id,file=b,title=Native.Title(h),minimized=Native.IsIconic(h),
                    blockedByPopup=Native.Modal(h),owned=Native.Owned(h),
                    elevatedOrUnknown=id.integrity<0||id.integrity>Native.ourIntegrity});
            }
            if(minimal)return new {ok=true,minimal=true,programs=groups.Take(120).Select(x=>new {program=x.Key,windows=x.Value}).ToArray(),truncated=truncated||groups.Count>120};
            return new {ok=true,minimal=false,windows=windows,truncated=truncated};
        }
        public static object Versions(Request q) {
            var files=new List<Binary>();
            var seen=new HashSet<string>(Cmp);
            var todo=new Queue<KeyValuePair<string,int>>();
            int skipped=0,visited=0;bool truncated=false;
            foreach(var p in q.paths)todo.Enqueue(new KeyValuePair<string,int>(p,0));
            while(todo.Count>0) {
                var item=todo.Dequeue();
                string path=item.Key;
                if(!seen.Add(path))continue;
                if(seen.Count>256||visited>4096||files.Count>=32){truncated=true;break;}
                try {
                    if(Named(path,q.program)){
                        files.Add(Metadata(path,q.digest));continue;
                    }
                    string root=Local(path,true);
                    foreach(var p in Directory.EnumerateFileSystemEntries(root)){
                        if(++visited>4096){truncated=true;break;}
                        bool match=Named(p,q.program);
                        if(!match&&item.Value>=q.depth)continue;
                        try {
                            var a=File.GetAttributes(p);
                            if((a&(FileAttributes.ReparsePoint|FileAttributes.Offline))!=0){skipped++;continue;}
                            if(match&&(a&FileAttributes.Directory)==0){
                                if(seen.Add(p))files.Add(Metadata(p,q.digest));
                                if(files.Count>=32){truncated=true;break;}
                            }
                            else if(item.Value<q.depth&&(a&FileAttributes.Directory)!=0)
                                todo.Enqueue(new KeyValuePair<string,int>(p,item.Value+1));
                        }catch{skipped++;}
                    }
                } catch {skipped++;}
            }
            return new {ok=true,files=files,skipped=skipped,truncated=truncated};
        }
        public static void Check(Identity id,bool writing,bool explore) {
            Native.NeedDesktop();
            var h=Native.Handle(id.hwnd);
            var live=Native.Identify(h);
            if(!id.Same(live)||!Native.WindowInDesktop(h))throw new Block("WINDOW_CHANGED");
            if(!Native.IsWindowVisible(h)||Native.Cloaked(h))throw new Block("WINDOW_HIDDEN");
            if(live.integrity<0||live.integrity>Native.ourIntegrity||Native.ourIntegrity<0)throw new Block("ACCESS_DENIED");
            if(Regex.IsMatch(Path.GetFileName(live.path),@"^(consent|logonui|winlogon|lsass|credentialuibroker|credentialui|lockapp|securityhealthsystray|userinit)\.exe$",RegexOptions.IgnoreCase))throw new Block("PROTECTED_WINDOW");
            if(explore&&Native.IsIconic(h))throw new Block("WINDOW_MINIMIZED");
            if(writing){
                if(Native.ourIntegrity>=12288)throw new Block("ELEVATED_SERVER");
                if(TryMetadata(id.path,false).protectedApp)throw new Block("APP_READ_ONLY");
                if(Native.Owned(h))throw new Block("OWNED_WINDOW");
                if(Native.Modal(h))throw new Block("MODAL_BLOCKED");
                if(Native.IsHungAppWindow(h))throw new Block("WINDOW_HUNG");
                if(Native.GetForegroundWindow()==h)throw new Block("TARGET_FOREGROUND");
            }
        }
    }
}
