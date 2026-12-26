using System;
using System.Text;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Web.Script.Serialization;

[assembly:System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly:System.Reflection.AssemblyProduct("Windows Live UIA worker")]

namespace WindowsLive {
    // This is a private, one-request child process. The parent gives it only
    // validated fields via an anonymous stdin pipe. It has no listening port.
    #pragma warning disable 0649
    sealed class Request {
        public string operation,program,path,action,state,expectName,type,value,signature,guard,focus,stop;
        public string[] paths;
        public bool digest;
        public int maxDepth,maxNodes,index,waitMs,parent,depth;
        public Identity target;
    }
    #pragma warning restore 0649

    static class Worker {
        static readonly JavaScriptSerializer json=new JavaScriptSerializer { MaxJsonLength=1048576,RecursionLimit=32 };
        public static string Encode(object data){return json.Serialize(data);}
        public static void Send(object data){Console.WriteLine(Encode(data));Console.Out.Flush();}
        public static void CheckParent(Request q) {
            if(q.stop!=null&&File.Exists(q.stop))throw new Block("STOPPED");
            if(q.parent>0){
                try{using(var p=Process.GetProcessById(q.parent)){if(p.HasExited)throw new Block("PARENT_EXITED");}}
                catch(ArgumentException){throw new Block("PARENT_EXITED");}
            }
        }
        static object Run(Request q) {
            CheckParent(q);
            switch(q.operation){
                case "status":
                    return new {ok=true,desktopReady=Native.DesktopOK(),foregroundAvailable=Native.GetForegroundWindow()!=IntPtr.Zero,
                        elevated=Native.ourIntegrity>=12288,autoSetFocus=Tree.API.AutoSetFocus!=0,uia="IUIAutomation2",worker="1.0.0"};
                case "windows":return Inventory.Windows(q);
                case "versions":return Inventory.Versions(q);
                case "guard":return Guard.Monitor(q);
                case "lock":
                    Inventory.Check(q.target,false,false);
                    var h=Native.Handle(q.target.hwnd);
                    return new {ok=true,minimized=Native.IsIconic(h),modal=Native.Modal(h),file=Inventory.Metadata(q.target.path,q.digest)};
                case "inspect":
                    Inventory.Check(q.target,false,true);
                    var tree=new Tree(q);
                    Inventory.Check(q.target,false,true);
                    return tree.Snapshot();
                case "wait":return Tree.Wait(q);
                case "act":return Tree.Act(q);
                default:throw new Block("UNKNOWN_OPERATION");
            }
        }
        static string Error(Exception ex) {
            if(ex is Block)return ex.Message;
            // The COM client may surface an HRESULT without the managed UIA type.
            switch(unchecked((uint)ex.HResult)) {
                case 0x80040200:return "CONTROL_DISABLED";
                case 0x80040201:return "CONTROL_CHANGED";
                case 0x80040202:return "NO_BACKGROUND_PATTERN";
                case 0x80040203:return "UIA_PROVIDER_ERROR";
                case 0x80040204:return "PATTERN_UNAVAILABLE";
                case 0x80131505:return "UIA_TIMEOUT";
                case 0x80131509:return "PATTERN_OR_PROVIDER_UNAVAILABLE";
            }
            if(ex is UnauthorizedAccessException||ex.HResult==unchecked((int)0x80070005))return "ACCESS_DENIED";
            if(ex is ElementNotAvailableException)return "CONTROL_CHANGED";
            if(ex is ElementNotEnabledException)return "CONTROL_DISABLED";
            if(ex is NoClickablePointException)return "REQUIRES_FOREGROUND";
            if(ex is TimeoutException)return "UIA_TIMEOUT";
            if(ex is FileNotFoundException||ex is DirectoryNotFoundException)return "PATH_NOT_FOUND";
            if(ex is InvalidOperationException||ex is NotSupportedException)return "PATTERN_OR_PROVIDER_UNAVAILABLE";
            if(ex is COMException)return "UIA_PROVIDER_ERROR";
            return "UIA_FAILED";
        }
        [MTAThread]
        public static void Main(){
            Native.SetErrorMode(0x0001|0x0002|0x8000);
            Native.SetProcessDPIAware();
            Console.SetIn(new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false)));
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
            try {
                var input=Console.ReadLine();
                if(input==null||input.Length>64000)return;
                var q=json.Deserialize<Request>(input);
                Send(Run(q));
            }catch(Exception ex){
                Send(new {ok=false,code=Error(ex)});
            }
        }
    }
}
