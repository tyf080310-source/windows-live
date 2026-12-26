using System;
using System.Text;
using System.Windows;
using Element = WinUIA.IUIAutomationElement;
using System.Windows.Automation;
using System.Collections.Generic;
using System.Linq;
using System.Globalization;
using System.Threading;
using System.Diagnostics;

namespace WindowsLive {
    sealed class Row {
        public int index,parent,depth;
        public string type,name,toggle,reason;
        public bool enabled;
        public bool? selected;
        public string[] actions;
        internal Element element;
        internal string key;
        internal bool Has(string action){return Array.IndexOf(actions,action)>=0;}
    }

    // Use the raw walker with a per-element cache: no desktop descendants query, no
    // unbounded FindAll, no Value/TextPattern read during discovery.
    sealed class Tree {
        readonly Request q;
        readonly WinUIA.IUIAutomationCacheRequest cache;
        readonly WinUIA.IUIAutomationTreeWalker walker;
        static WinUIA.IUIAutomation2 api;
        public static WinUIA.IUIAutomation2 API {
            get {
                if(api==null){
                    try{
                        api=new WinUIA.CUIAutomation8();
                        api.AutoSetFocus=0;
                        api.ConnectionTimeout=1800;
                        api.TransactionTimeout=2000;
                        if(api.AutoSetFocus!=0)throw new Block("NO_FOCUS_OPT_OUT");
                    }catch{throw new Block("NO_FOCUS_OPT_OUT");}
                }
                return api;
            }
        }
        static Rect Box(WinUIA.tagRECT rc) {
            return rc.right<=rc.left||rc.bottom<=rc.top?Rect.Empty:
                new Rect(rc.left,rc.top,rc.right-rc.left,rc.bottom-rc.top);
        }
        static string Toggle(int x){return x==0?"off":x==1?"on":"indeterminate";}
        readonly List<string> shape=new List<string>();
        readonly HashSet<string> identities=new HashSet<string>();
        readonly Rect viewport;
        public readonly List<Row> rows=new List<Row>();
        public int skipped,examined;
        public bool truncated,modal,weakIdentity;
        public string signature;
        static readonly AutomationProperty[] props={
            AutomationElement.ProcessIdProperty,AutomationElement.RuntimeIdProperty,
            AutomationElement.IsPasswordProperty,AutomationElement.ControlTypeProperty,
            AutomationElement.IsEnabledProperty,AutomationElement.IsOffscreenProperty,
            AutomationElement.ClassNameProperty,AutomationElement.AutomationIdProperty,
            AutomationElement.NativeWindowHandleProperty,AutomationElement.BoundingRectangleProperty,
            AutomationElement.IsTogglePatternAvailableProperty,AutomationElement.IsInvokePatternAvailableProperty,
            AutomationElement.IsSelectionItemPatternAvailableProperty,AutomationElement.IsValuePatternAvailableProperty,
            TogglePattern.ToggleStateProperty,SelectionItemPattern.IsSelectedProperty,
            ValuePattern.IsReadOnlyProperty,WindowPattern.IsModalProperty
        };
        static object Cached(Element e,AutomationProperty p) {
            return e.GetCachedPropertyValueEx(p.Id,1);
        }
        static string Metadata(Element e,AutomationProperty p) {
            return e.GetCurrentPropertyValueEx(p.Id,1) as string ?? "";
        }
        static bool Input(ControlType t) {
            return t==ControlType.Edit || t==ControlType.Spinner || t==ControlType.ComboBox;
        }
        static string Label(Element e) {
            var label=e.CurrentLabeledBy;
            if(label==null||label.CurrentProcessId!=e.CurrentProcessId||label.CurrentIsPassword!=0
                ||label.CurrentIsOffscreen!=0||label.CurrentControlType!=ControlType.Text.Id)return "";
            // Do not follow an arbitrary LabeledBy relation to another window.
            var labelRoot=WindowRoot(label);var editRoot=WindowRoot(e);
            if(labelRoot==IntPtr.Zero||labelRoot!=editRoot)return "";
            return Metadata(label,AutomationElement.NameProperty);
        }
        static IntPtr WindowRoot(Element node) {
            for(int d=0;node!=null&&d<=20;d++){
                var h=node.CurrentNativeWindowHandle;
                if(h!=IntPtr.Zero)return Native.GetAncestor(h,2);
                node=API.RawViewWalker.GetParentElement(node);
            }
            return IntPtr.Zero;
        }
        public Tree(Request req) {
            q=req;
            if(q.maxNodes<1||q.maxNodes>400||q.maxDepth<1||q.maxDepth>20)throw new Block("LIMIT_INVALID");
            var hwnd=Native.Handle(q.target.hwnd);
            cache=API.CreateCacheRequest();
            walker=API.RawViewWalker;
            cache.TreeScope=WinUIA.TreeScope.TreeScope_Element;
            cache.TreeFilter=API.RawViewCondition;
            foreach(var p in props)cache.AddProperty(p.Id);
            Element root=API.ElementFromHandleBuildCache(hwnd,cache);
            if(root==null||root.CachedProcessId!=q.target.pid||root.CachedNativeWindowHandle!=hwnd)
                throw new Block("UIA_WRONG_ROOT");
            viewport=Box(root.CachedBoundingRectangle);
            if(viewport.IsEmpty||viewport.Width<=0||viewport.Height<=0||root.CachedIsOffscreen!=0)
                throw new Block("UIA_NOT_VISIBLE");
            bool previousPrivate=false;
            Walk(root,-1,0,ref previousPrivate);
            signature=Policy.Hash(examined+"/"+skipped+"\n"+String.Join("\n",shape));
        }
        void Walk(Element e,int parent,int depth,ref bool previousPrivate) {
            if(++examined>q.maxNodes){truncated=true;return;}
            if((examined%20)==0) {
                Native.NeedDesktop();
                if(q.operation=="act")Guard.Gate(q);
            }
            var fallback=ControlType.Custom;
            var t=ControlType.LookupById(e.CachedControlType)??fallback;
            var rect=Box(e.CachedBoundingRectangle);
            if(e.CachedIsOffscreen!=0 || rect.IsEmpty || rect.Width<=0||rect.Height<=0||!viewport.IntersectsWith(rect))return;
            if(t==ControlType.TitleBar||t==ControlType.MenuBar||t==ControlType.Thumb)return;
            if(depth>0&&t==ControlType.Window){modal=true;return;}
            if(depth>0&&Object.Equals(Cached(e,WindowPattern.IsModalProperty),true)){modal=true;return;}
            var input=Input(t);
            bool previous=previousPrivate;
            previousPrivate=false;
            var pwd=Cached(e,AutomationElement.IsPasswordProperty);
            string cls=e.CachedClassName??"", aid=e.CachedAutomationId??"";
            if(Object.Equals(pwd,true)||(input&&(!Object.Equals(pwd,false)||previous))
                ||Policy.Secret(cls)||Policy.Secret(aid)) {
                skipped++;previousPrivate=!input;return;
            }
            // A label can reveal an OTP field even when IsPassword is false.
            var raw=Metadata(e,AutomationElement.NameProperty);
            string label=input?Label(e):"";
            if(Policy.Secret(raw)||Policy.Secret(label)||(input&&Policy.Secret(Metadata(e,AutomationElement.HelpTextProperty)))) {
                skipped++;previousPrivate=!input;return;
            }
            // Editable names can be aliases of the actual content. Only expose a
            // separate Text label or a stable automation id. Never walk the editor.
            if(input&&label==""&&String.IsNullOrWhiteSpace(aid)){skipped++;return;}
            var name=Policy.Clean(input?(label==""?aid:label):raw,144);
            var type=t.ProgrammaticName.Replace("ControlType.","");
            int index=rows.Count;
            var rid=Cached(e,AutomationElement.RuntimeIdProperty) as int[];
            if(rid==null||rid.Length==0)rid=e.GetRuntimeId();
            string runtime=rid==null?"":String.Join(".",rid);
            bool unique=runtime.Length>0&&identities.Add(runtime);
            if(!unique)weakIdentity=true;
            string key=Policy.Hash(Worker.Encode(new object[]{runtime,e.CachedProcessId,e.CachedNativeWindowHandle.ToInt64(),cls,aid,type,name}));
            var r=new Row{index=index,parent=parent,depth=depth,type=type,name=name,enabled=e.CachedIsEnabled!=0,element=e,key=key};
            var actions=new List<string>();
            if(Object.Equals(Cached(e,AutomationElement.IsTogglePatternAvailableProperty),true)){
                var state=Cached(e,TogglePattern.ToggleStateProperty);
                if(state is int)r.toggle=Toggle((int)state);
            }
            if(Object.Equals(Cached(e,AutomationElement.IsSelectionItemPatternAvailableProperty),true))
                r.selected=Cached(e,SelectionItemPattern.IsSelectedProperty) as bool?;
            if(e.CachedProcessId!=q.target.pid)r.reason="CROSS_PROCESS_READ_ONLY";
            else if(!r.enabled)r.reason="CONTROL_DISABLED";
            else if(!unique||name==""||raw.Length>144)r.reason="INSUFFICIENT_IDENTITY";
            else if(!Object.Equals(pwd,false))r.reason="SENSITIVITY_UNKNOWN";
            else if(depth==0)r.reason="ROOT_READ_ONLY";
            else {
                if((t==ControlType.CheckBox||t==ControlType.Button) && r.toggle!=null)
                    actions.Add("toggle");
                if((t==ControlType.ListItem||t==ControlType.TabItem||t==ControlType.RadioButton)&&r.selected.HasValue)
                    actions.Add("select");
                if(t==ControlType.Button&&r.toggle==null&&Object.Equals(Cached(e,AutomationElement.IsInvokePatternAvailableProperty),true))
                    actions.Add("invoke");
                if(t==ControlType.Edit&&label!=""&&Object.Equals(Cached(e,AutomationElement.IsValuePatternAvailableProperty),true)
                    &&Object.Equals(Cached(e,ValuePattern.IsReadOnlyProperty),false))
                    actions.Add("set_value");
                if(actions.Count==0)r.reason=t==ControlType.Edit&&label==""?"LABEL_REQUIRED":"NO_BACKGROUND_PATTERN";
            }
            r.actions=actions.ToArray();rows.Add(r);
            shape.Add(Worker.Encode(new object[]{r.key,parent,depth,r.enabled,r.toggle,r.selected,r.actions,rect.ToString(CultureInfo.InvariantCulture)}));
            if(input)return;
            var child=walker.GetFirstChildElementBuildCache(e,cache);
            if(depth>=q.maxDepth){if(child!=null)truncated=true;return;}
            bool prior=false;
            while(child!=null) {
                if(examined>=q.maxNodes){truncated=true;break;}
                Walk(child,index,depth+1,ref prior);
                if(examined>=q.maxNodes && truncated)break;
                child=walker.GetNextSiblingElementBuildCache(child,cache);
            }
        }
        public object Snapshot() {
            return new {ok=true,rows=rows,signature=signature,truncated=truncated,skippedSensitive=skipped,
                examined=examined,weakIdentity=weakIdentity,modal=modal||Native.Modal(Native.Handle(q.target.hwnd)),
                accessibility=rows.Count<=1?"UIA_INSUFFICIENT":"available"};
        }
        public bool Matches(string name,string state,string type) {
            return rows.Any(r=>String.Equals(name,r.name,StringComparison.Ordinal)&&(type==null||type==r.type)
                &&(state==null||state=="visible"||state==r.toggle||(state=="selected"&&r.selected==true)
                ||(state=="enabled"&&r.enabled)||(state=="disabled"&&!r.enabled)));
        }
        public static object Wait(Request q) {
            var timer=Stopwatch.StartNew();
            int attempts=0;bool partial=false;
            do{
                Inventory.Check(q.target,false,true);
                var tree=new Tree(q);attempts++;
                Inventory.Check(q.target,false,true);
                partial|=tree.truncated;
                if(tree.Matches(q.expectName,q.state,q.type))
                    return new {ok=true,matched=true,attempts=attempts,truncated=tree.truncated};
                int remaining=q.waitMs-(int)timer.ElapsedMilliseconds;
                if(remaining<=0)break;
                Thread.Sleep(Math.Min(140,remaining));
            }while(timer.ElapsedMilliseconds<q.waitMs);
            return new {ok=true,matched=false,attempts=attempts,truncated=partial};
        }
        static void Validate(Row r,Request q) {
            var e=r.element;
            if(e.CurrentIsEnabled==0||e.CurrentIsOffscreen!=0||e.CurrentProcessId!=q.target.pid||e.CurrentIsPassword!=0
                ||WindowRoot(e)!=Native.Handle(q.target.hwnd))
                throw new Block("CONTROL_CHANGED");
            if(Policy.Secret(e.CurrentAutomationId)||Policy.Secret(e.CurrentName)||Policy.Secret(e.CurrentClassName))
                throw new Block("CONTROL_CHANGED");
            if(q.action=="set_value"&&(Label(e)!=r.name||Policy.Secret(Metadata(e,AutomationElement.HelpTextProperty))))
                throw new Block("CONTROL_CHANGED");
            if(q.action!="set_value"&&Policy.Clean(e.CurrentName,144)!=r.name)throw new Block("CONTROL_CHANGED");
        }
        public static object Act(Request q) {
            Guard.Gate(q);
            Inventory.Check(q.target,true,true);
            var before=new Tree(q);
            if(before.modal)throw new Block("MODAL_BLOCKED");
            if(before.truncated)throw new Block("TREE_TRUNCATED");
            if(before.weakIdentity)throw new Block("INSUFFICIENT_IDENTITY");
            if(before.signature!=q.signature||q.index<0||q.index>=before.rows.Count)throw new Block("TREE_CHANGED");
            var r=before.rows[q.index];
            if(!r.Has(q.action))throw new Block(r.actions.Length==0?r.reason:"PATTERN_UNAVAILABLE");
            var e=r.element;
            Validate(r,q);
            Action send;
            bool already=false;
            switch(q.action) {
                case "toggle":
                    if(q.state!="on"&&q.state!="off")throw new Block("EXPECTED_STATE_REQUIRED");
                    var toggle=(WinUIA.IUIAutomationTogglePattern)(object)e.GetCurrentPattern(TogglePattern.Pattern.Id);
                    if(Toggle((int)toggle.CurrentToggleState)!=r.toggle||r.toggle=="indeterminate")
                        throw new Block("CONTROL_CHANGED");
                    already=r.toggle==q.state;
                    send=toggle.Toggle;break;
                case "select":
                    var select=(WinUIA.IUIAutomationSelectionItemPattern)(object)e.GetCurrentPattern(SelectionItemPattern.Pattern.Id);
                    if((select.CurrentIsSelected!=0)!=r.selected)throw new Block("CONTROL_CHANGED");
                    already=(select.CurrentIsSelected!=0);
                    send=select.Select;break;
                case "set_value":
                    if(q.value==null||q.value.Length>256||Policy.Secret(q.value))throw new Block("SENSITIVE_INPUT");
                    var value=(WinUIA.IUIAutomationValuePattern)(object)e.GetCurrentPattern(ValuePattern.Pattern.Id);
                    if(value.CurrentIsReadOnly!=0)throw new Block("READ_ONLY_FIELD");
                    already=String.Equals(value.CurrentValue,q.value,StringComparison.Ordinal);
                    send=delegate{value.SetValue(q.value);};break;
                case "invoke":
                    if(String.IsNullOrWhiteSpace(q.expectName)||before.Matches(q.expectName,null,null))
                        throw new Block("EXPECTATION_NOT_NEW");
                    var invoke=(WinUIA.IUIAutomationInvokePattern)(object)e.GetCurrentPattern(InvokePattern.Pattern.Id);
                    send=invoke.Invoke;break;
                default:throw new Block("PATTERN_UNAVAILABLE");
            }
            Inventory.Check(q.target,true,true);
            Validate(r,q);
            Guard.Gate(q);
            if(already)return new {ok=true,requested=false,verified=true,code="ALREADY_MATCHED"};
            // A single dispatch boundary. Stream both markers to the parent before
            // waiting for slow providers. Once entered, an error is never retried.
            if(API.AutoSetFocus!=0)throw new Block("NO_FOCUS_OPT_OUT");
            Worker.Send(new {progress="dispatching"});
            send();
            Worker.Send(new {progress="requested"});
            var elapsed=Stopwatch.StartNew();
            int reads=0,stable=0;
            while(elapsed.ElapsedMilliseconds<1500){
                Thread.Sleep(65);
                Inventory.Check(q.target,true,true);
                Guard.Gate(q);
                var after=new Tree(q);reads++;
                if(after.modal)throw new Block("MODAL_BLOCKED");
                if(after.truncated)throw new Block("READBACK_INCOMPLETE");
                bool matches=false;
                if(q.action=="invoke")matches=after.Matches(q.expectName,null,null);
                else{
                    var seen=after.rows.Where(x=>x.key==r.key).ToList();
                    if(seen.Count!=1)throw new Block("CONTROL_REPLACED");
                    var current=seen[0];
                    if(q.action=="toggle")matches=current.toggle==q.state;
                    if(q.action=="select")matches=current.selected==true;
                    if(q.action=="set_value"&&current.Has("set_value")){
                        Validate(current,q);
                        var v=(WinUIA.IUIAutomationValuePattern)(object)current.element.GetCurrentPattern(ValuePattern.Pattern.Id);
                        matches=String.Equals(v.CurrentValue,q.value,StringComparison.Ordinal);
                    }
                }
                stable=matches?stable+1:0;
                if(stable>=2) {
                    Inventory.Check(q.target,true,true);Guard.Gate(q);
                    return new {ok=true,requested=true,verified=true,code="VERIFIED",reads=reads,
                        observed=q.action=="toggle"?q.state:q.action=="select"?"selected":q.action=="invoke"?"new_label_visible":"value_matches"};
                }
            }
            throw new Block("EXPECTATION_NOT_OBSERVED");
        }
    }
}
