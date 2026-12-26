using System;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace WindowsLive {
    sealed class Block : Exception {
        public Block(string code) : base(code) {}
    }

    static class Policy {
        // Do not export provider exception strings. They can contain user data.
        static readonly Regex Private = new Regex(
            @"密码|密碼|口令|口訣|验证码|驗證碼|校验码|动态码|短信码|安全码|认证码|授权码|密钥|私钥|助记词|恢复码|支付|银行卡|信用卡|令牌|身份证|凭据|账号|账户|手机号|手机号码|邮箱|电子邮件|敏感|机密|保密|登录|登入|密保|密码箱|通行码|pass(word|phrase|code|wd|key)|pwd|pin(code|number|entry|input|field|box)?\b|^pin|totp|otp|[2m]fa|captcha|verification|verif(y|ication)code|authentication|authcode|one.?time|security.?code|recovery.?code|access.?code|confirmation.?code|activation.?code|secret|credential|token|bearer|private.?key|api.?key|access.?key|credit.?card|card.?number|billing|ssn\b|cv[v2]|cvc|seed.?phrase|e.?mail|phone.?number|user.?name|log.?in|sign.?in|sensitive|confidential|\b\d{4,8}\b|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|(?:\d[ -]?){13,19}",
            RegexOptions.IgnoreCase|RegexOptions.CultureInvariant,TimeSpan.FromMilliseconds(80));
        static readonly Regex Invisible = new Regex(@"[\p{Cc}\p{Cf}\u2028\u2029]");
        public static bool Secret(string s) {
            if(String.IsNullOrEmpty(s))return false;
            if(s.Length>2048)return true;
            string normalized=Invisible.Replace(s.Normalize(NormalizationForm.FormKC),"");
            return Private.IsMatch(normalized) || Private.IsMatch(Regex.Replace(normalized,@"[\s_\-.:]+",""));
        }
        public static string Clean(string value,int limit) {
            if(String.IsNullOrEmpty(value))return "";
            string s=Invisible.Replace(value," ").Trim();
            int n=Math.Min(s.Length,limit);
            if(n>0 && Char.IsHighSurrogate(s[n-1]))n--;
            return s.Substring(0,n);
        }
        public static string Hash(string data) {
            using(var sha=SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(data))).Replace("-","").ToLowerInvariant();
        }
    }

    static class Native {
        public delegate bool EnumProc(IntPtr w,IntPtr param);
        public delegate void HookProc(IntPtr hook,uint ev,IntPtr hwnd,int obj,int child,uint thread,uint time);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback,IntPtr param);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr w);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);
        [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr w);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
        [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr w);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr w,int cmd);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr w,uint type);
        [DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr w);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w,StringBuilder s,int max);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w,StringBuilder s,int max);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w,out uint proc);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr w,uint id,out uint data,uint size);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint thread,ref Gui info);
        [DllImport("user32.dll")] public static extern IntPtr SetWinEventHook(uint lo,uint hi,IntPtr dll,HookProc proc,uint pid,uint tid,uint flags);
        [DllImport("user32.dll")] public static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("user32.dll")] public static extern bool PeekMessage(out Msg m,IntPtr w,uint lo,uint hi,uint remove);
        [DllImport("user32.dll")] public static extern bool TranslateMessage(ref Msg m);
        [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref Msg m);
        [StructLayout(LayoutKind.Sequential)] public struct Gui {
            public int size,flags; public IntPtr active,focus,capture,menu,move,caret;
            public int x1,y1,x2,y2;
        }
        [StructLayout(LayoutKind.Sequential)] public struct Msg {
            public IntPtr hwnd; public uint message; public UIntPtr wp; public IntPtr lp;
            public uint time; public int x,y; public uint priv;
        }

        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p,out long created,out long exited,out long kernel,out long user);
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p,uint flags,StringBuilder s,ref int n);
        [DllImport("kernel32.dll")] static extern bool ProcessIdToSessionId(uint p,out uint session);
        [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p,uint desired,out IntPtr t);
        [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t,int kind,IntPtr data,int size,out int required);
        [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
        [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid,uint idx);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint tid);
        [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
        [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
        [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr obj,int index,StringBuilder s,int count,out int needed);
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern uint GetDriveType(string path);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("kernel32.dll")] public static extern uint SetErrorMode(uint mode);

        static readonly uint ourSession=(uint)Process.GetCurrentProcess().SessionId;
        public static readonly int ourIntegrity=Integrity(Process.GetCurrentProcess().Handle);
        static int Integrity(IntPtr p) {
            IntPtr token;
            if(!OpenProcessToken(p,8,out token))return -1;
            try {
                int n;
                GetTokenInformation(token,25,IntPtr.Zero,0,out n);
                if(n<=0||n>8192)return -1;
                IntPtr buf=Marshal.AllocHGlobal(n);
                try {
                    if(!GetTokenInformation(token,25,buf,n,out n))return -1;
                    var sid=Marshal.ReadIntPtr(buf);
                    var count=Marshal.ReadByte(GetSidSubAuthorityCount(sid));
                    return count==0?-1:Marshal.ReadInt32(GetSidSubAuthority(sid,(uint)(count-1)));
                } finally { Marshal.FreeHGlobal(buf); }
            } finally { CloseHandle(token); }
        }
        static string ObjectName(IntPtr h) {
            var s=new StringBuilder(256); int needed;
            return h!=IntPtr.Zero&&GetUserObjectInformation(h,2,s,s.Capacity*2,out needed)?s.ToString():"";
        }
        public static bool DesktopOK() {
            if(ourSession==0 || !Environment.UserInteractive || !ObjectName(GetProcessWindowStation()).Equals("WinSta0",StringComparison.OrdinalIgnoreCase))return false;
            if(!ObjectName(GetThreadDesktop(GetCurrentThreadId())).Equals("Default",StringComparison.OrdinalIgnoreCase))return false;
            IntPtr d=OpenInputDesktop(0,false,1);
            if(d==IntPtr.Zero)return false;
            try{return ObjectName(d).Equals("Default",StringComparison.OrdinalIgnoreCase);}
            finally{CloseDesktop(d);}
        }
        public static void NeedDesktop() {if(!DesktopOK())throw new Block("DESKTOP_UNAVAILABLE");}
        public static bool Cloaked(IntPtr w) {
            uint c;
            return DwmGetWindowAttribute(w,14,out c,4)==0 && c!=0;
        }
        public static string ClassOf(IntPtr w) {
            var b=new StringBuilder(256); GetClassName(w,b,b.Capacity);return b.ToString();
        }
        public static string Title(IntPtr w) {
            var b=new StringBuilder(513); GetWindowText(w,b,b.Capacity);
            return Policy.Secret(b.ToString())?"[已隐藏]":Policy.Clean(b.ToString(),112);
        }
        public static string Hex(IntPtr w){return "0x"+w.ToInt64().ToString("X");}
        public static IntPtr Handle(string h) {return new IntPtr(Convert.ToInt64(h,16));}
        public static uint Pid(IntPtr w) {uint p;GetWindowThreadProcessId(w,out p);return p;}
        public static bool WindowInDesktop(IntPtr w) {
            bool found=false;
            EnumWindows(delegate(IntPtr x,IntPtr unused){ if(w!=x)return true;found=true;return false;},IntPtr.Zero);
            return found;
        }
        public static Identity Identify(IntPtr w) {
            uint pid,session;
            uint tid=GetWindowThreadProcessId(w,out pid);
            if(tid==0||pid==0||!IsWindow(w)||GetAncestor(w,2)!=w)throw new Block("WINDOW_CHANGED");
            if(!ProcessIdToSessionId(pid,out session)||session!=ourSession)throw new Block("SESSION_MISMATCH");
            var p=OpenProcess(0x1000,false,pid); // QUERY_LIMITED_INFORMATION
            if(p==IntPtr.Zero)throw new Block("ACCESS_DENIED");
            try{
                var s=new StringBuilder(32768);int n=s.Capacity;
                long start,exit,k,u;
                if(!GetProcessTimes(p,out start,out exit,out k,out u)||exit!=0||!QueryFullProcessImageName(p,0,s,ref n))
                    throw new Block("ACCESS_DENIED");
                var i=new Identity {hwnd=Hex(w),pid=pid,thread=tid,startedUtc=DateTime.FromFileTimeUtc(start).ToString("o"),
                    path=s.ToString(),windowClass=ClassOf(w),integrity=Integrity(p)};
                if(i.windowClass==""||Pid(w)!=pid)throw new Block("WINDOW_CHANGED");
                return i;
            } finally {CloseHandle(p);}
        }
        public static bool Owned(IntPtr h) {
            var owner=GetWindow(h,4);
            // A taskbar-less WPF tool window can have a hidden helper owner.
            return owner!=IntPtr.Zero&&(IsWindowVisible(owner)||Pid(owner)!=Pid(h));
        }
        public static bool Modal(IntPtr h) {
            if(!IsWindowEnabled(h))return true;
            IntPtr popup=GetLastActivePopup(h);
            if(popup!=h&&popup!=IntPtr.Zero&&IsWindowVisible(popup)&&!Cloaked(popup))return true;
            bool owned=false;
            EnumWindows(delegate(IntPtr x,IntPtr unused) {
                if(x!=h&&IsWindowVisible(x)&&GetWindow(x,4)==h&&!Cloaked(x)){owned=true;return false;}
                return true;
            },IntPtr.Zero);
            return owned;
        }
    }

    sealed class Identity {
        public uint pid,thread;
        public int integrity;
        public string hwnd,startedUtc,path,windowClass;
        public bool Same(Identity x) {
            return pid==x.pid&&thread==x.thread&&startedUtc==x.startedUtc&&hwnd==x.hwnd
                &&String.Equals(path,x.path,StringComparison.OrdinalIgnoreCase)&&windowClass==x.windowClass&&integrity==x.integrity;
        }
    }
}
