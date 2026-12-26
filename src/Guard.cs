using System;
using System.IO;
using System.Threading;
using System.Runtime.InteropServices;
using System.Diagnostics;

namespace WindowsLive {
    // Out-of-context accessibility event observer. No keyboard hook, no window activation.
    static class Guard {
        public static string Focus() {
            IntPtr h=Native.GetForegroundWindow();uint pid;
            var tid=Native.GetWindowThreadProcessId(h,out pid);
            var gui=new Native.Gui {size=Marshal.SizeOf(typeof(Native.Gui))};
            if(h==IntPtr.Zero||tid==0||!Native.GetGUIThreadInfo(tid,ref gui)||gui.active!=h)
                throw new Block("FOCUS_UNAVAILABLE");
            return Native.Hex(h)+"/"+Native.Hex(gui.focus)+"/"+pid+"/"+tid;
        }
        static string EventName(Request q) {return @"Local\WindowsLiveGuard-"+q.guard;}
        public static void Gate(Request q) {
            Worker.CheckParent(q);
            if(q.guard==null||q.focus==null)throw new Block("GUARD_LOST");
            if(Focus()!=q.focus)throw new Block("FOCUS_CHANGED");
            try{
                using(var signal=EventWaitHandle.OpenExisting(EventName(q))){
                    if(signal.WaitOne(0))throw new Block("GUARD_TRIPPED");
                }
            }catch(WaitHandleCannotBeOpenedException){throw new Block("GUARD_LOST");}
        }
        public static object Monitor(Request q) {
            Inventory.Check(q.target,true,true);
            string focus=Focus(),why=null;
            IntPtr target=Native.Handle(q.target.hwnd);
            bool created;
            using(var signal=new EventWaitHandle(false,EventResetMode.ManualReset,EventName(q),out created)) {
                if(!created)throw new Block("GUARD_LOST");
                Action<string> trip=delegate(string reason){if(why==null){why=reason;signal.Set();}};
                Native.HookProc fn=delegate(IntPtr hook,uint ev,IntPtr h,int obj,int child,uint thread,uint time) {
                    try{
                        if(ev==3 && (h==IntPtr.Zero||!focus.StartsWith(Native.Hex(h)+"/",StringComparison.Ordinal)))
                            trip("FOCUS_CHANGED");
                        if(ev==0x8005 && (Focus()!=focus || (h!=IntPtr.Zero && Native.GetAncestor(h,2)==Native.GetForegroundWindow() && h!=target)))
                            trip("FOCUS_CHANGED");
                        if(ev==0x8001 && obj==0 && h==target)trip("WINDOW_CHANGED");
                        if(ev==0x8002 && obj==0 && h!=target && Native.GetWindow(h,4)==target)trip("MODAL_BLOCKED");
                    }catch{trip("FOCUS_CHANGED");}
                };
                var fg=Native.SetWinEventHook(3,3,IntPtr.Zero,fn,0,0,0);
                var fc=Native.SetWinEventHook(0x8005,0x8005,IntPtr.Zero,fn,0,0,0);
                var own=Native.SetWinEventHook(0x8001,0x8002,IntPtr.Zero,fn,q.target.pid,0,0);
                try{
                    if(fg==IntPtr.Zero||fc==IntPtr.Zero||own==IntPtr.Zero)throw new Block("GUARD_UNAVAILABLE");
                    if(focus!=Focus())throw new Block("FOCUS_CHANGED");
                    Worker.Send(new {ok=true,watching=true,focus=focus});
                    var clock=Stopwatch.StartNew();
                    long next=0;
                    while(why==null) {
                        Native.Msg m;
                        for(int i=0;i<100&&Native.PeekMessage(out m,IntPtr.Zero,0,0,1);i++) {
                            Native.TranslateMessage(ref m);Native.DispatchMessage(ref m);
                        }
                        try{
                            if(Focus()!=focus)trip("FOCUS_CHANGED");
                            if(clock.ElapsedMilliseconds>=next){
                                next=clock.ElapsedMilliseconds+90;
                                Worker.CheckParent(q);
                                Native.NeedDesktop();
                                if(clock.ElapsedMilliseconds>300000)trip("WRITE_LEASE_EXPIRED");
                                if(!Native.IsWindow(target)||Native.Pid(target)!=q.target.pid)trip("WINDOW_CHANGED");
                                if(!Native.IsWindowEnabled(target))trip("MODAL_BLOCKED");
                                if(Native.IsIconic(target))trip("WINDOW_MINIMIZED");
                            }
                        } catch(Block e){trip(e.Message=="FOCUS_UNAVAILABLE"?"FOCUS_CHANGED":e.Message);}
                        Thread.Sleep(12);
                    }
                    return new {ok=false,code=why};
                }finally{
                    signal.Set();
                    Native.UnhookWinEvent(fg);Native.UnhookWinEvent(fc);Native.UnhookWinEvent(own);
                    GC.KeepAlive(fn);
                }
            }
        }
    }
}
