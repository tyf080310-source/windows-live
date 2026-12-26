using System;
using System.Linq;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Automation;
using System.Windows.Interop;
using System.Windows.Media;
using System.Threading;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Threading;

[assembly:System.Reflection.AssemblyProduct("Windows Live harmless UIA sample")]
#if BUILD_A
[assembly:System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly:System.Reflection.AssemblyFileVersion("1.0.0.0")]
#else
[assembly:System.Reflection.AssemblyVersion("2.0.0.0")]
[assembly:System.Reflection.AssemblyFileVersion("2.0.0.0")]
#endif
namespace WindowsLiveSample {
    static class Program {
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint flags);
        [DllImport("user32.dll")] static extern bool EnableWindow(IntPtr h,bool enabled);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out RectI box);
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(PointI p);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flag);
        [StructLayout(LayoutKind.Sequential)] struct RectI {public int l,t,r,b;}
        [StructLayout(LayoutKind.Sequential)] struct PointI {public int x,y;}
        static Window main,popup;
        static StackPanel stack;
        static TextBox normal;
        static TextBlock result;
        static CheckBox option;
        static ListBox list;
        static int toggles,invocations,manual,noops,blocked;
        static bool fixture;
        static IntPtr Handle {get{return new WindowInteropHelper(main).Handle;}}
        static string Edition {
            get {
                #if BUILD_A
                return "A";
                #else
                return "B";
                #endif
            }
        }
        static void Bottom(Window w) {
            // Test windows only. HWND_BOTTOM + SWP_NOACTIVATE + fixed position/size.
            SetWindowPos(new WindowInteropHelper(w).Handle,new IntPtr(1),0,0,0,0,0x13);
        }
        static void Output(object value) {
            if(fixture) {
                Console.WriteLine(new JavaScriptSerializer().Serialize(value));
                Console.Out.Flush();
            }
        }
        static void Add(FrameworkElement w) {
            w.Margin=new Thickness(0,2,0,2);stack.Children.Add(w);
        }
        static CheckBox NewOption() {
            var cb=new CheckBox { Content="显示示例提示",IsChecked=false,FontSize=15,Margin=new Thickness(0,2,0,2) };
            AutomationProperties.SetAutomationId(cb,"showHints");
            cb.Checked+=delegate{toggles++;};cb.Unchecked+=delegate{toggles++;};
            return cb;
        }
        static Button Btn(string name,RoutedEventHandler onClick) {
            var b=new Button{Content=name,Padding=new Thickness(8,3,8,3),Margin=new Thickness(0,0,5,0)};
            b.Click+=onClick;return b;
        }
        static void Init() {
            stack=new StackPanel{Margin=new Thickness(15,10,15,10)};
            main=new Window {
                Width=364,Height=385,Title="Windows Live · 同名测试",Content=stack,
                ResizeMode=ResizeMode.NoResize,ShowActivated=false,ShowInTaskbar=!fixture,Background=Brushes.White,
                WindowStartupLocation=WindowStartupLocation.Manual,
                Left=fixture?65:Edition=="A"?75:465,Top=70
            };
            main.SourceInitialized+=delegate{if(fixture)Bottom(main);};
            Add(new TextBlock {Text="测试窗口 "+Edition+"    /    仅保存在内存",FontWeight=FontWeights.Bold,
                FontSize=17,Foreground=new SolidColorBrush(Color.FromRgb(17,74,107))});
            option=NewOption();Add(option);
            var label=new TextBlock{Text="普通备注"};
            Add(label);
            normal=new TextBox{Text="",Padding=new Thickness(5,3,5,3)};
            AutomationProperties.SetLabeledBy(normal,label);
            AutomationProperties.SetAutomationId(normal,"note");
            Add(normal);
            list=new ListBox{Height=50,SelectionMode=SelectionMode.Single};
            list.Items.Add(new ListBoxItem { Content="样式一" });
            list.Items.Add(new ListBoxItem { Content="样式二" });
            list.SelectedIndex=0;Add(list);
            var row=new StackPanel {Orientation=Orientation.Horizontal};
            row.Children.Add(Btn("生成预览",delegate{invocations++;result.Text="预览已生成";}));
            row.Children.Add(Btn("无回显",delegate{noops++;}));
            row.Children.Add(Btn("已禁用",delegate{blocked++;}));row.Children[2].IsEnabled=false;
            Add(row);
            var custom=new TextBlock{Text="仅鼠标区域",Background=Brushes.AliceBlue,Padding=new Thickness(3)};
            custom.MouseLeftButtonDown+=delegate{manual++;};
            Add(custom);
            var secrets=new StackPanel {Orientation=Orientation.Horizontal};
            var password=new PasswordBox{Password="masked-fixture",Width=135};
            AutomationProperties.SetName(password,"DoNotExposePassBox");
            AutomationProperties.SetAutomationId(password,"shield");
            var otp=new TextBox{Text="otp-fixture-do-not-export",Width=162};
            AutomationProperties.SetName(otp,"一次性验证码");
            AutomationProperties.SetAutomationId(otp,"verificationCode");
            secrets.Children.Add(password);secrets.Children.Add(otp);Add(secrets);
            result=new TextBlock{Text="等待预览",Foreground=Brushes.Teal};Add(result);
            if(fixture){
                var tests=new StackPanel{Orientation=Orientation.Horizontal};
                tests.Children.Add(Btn("慢回显",delegate{noops++;Thread.Sleep(3100);result.Text="慢操作结束";}));
                tests.Children.Add(Btn("打开确认",delegate{Modal();}));
                tests.Children.Add(Btn("延迟预览",delegate{var delay=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(320)};delay.Tick+=delegate{delay.Stop();result.Text="延迟完成";};delay.Start();}));
                Add(tests);
            }
        }
        static void Modal() {
            if(popup!=null)return;
            popup=new Window{Owner=main,Title="仅测试确认",Content=new TextBlock{Text="等待关闭测试框"},
                Width=240,Height=120,ShowActivated=false,ShowInTaskbar=false,
                WindowStartupLocation=WindowStartupLocation.CenterOwner};
            popup.Closed+=delegate{popup=null;EnableWindow(Handle,true);};
            // Real owned HWND and disabled owner, with no foreground activation.
            EnableWindow(Handle,false);
            popup.Show();Bottom(popup);
        }
        static bool Covered() {
            RectI box;if(!GetWindowRect(Handle,out box))return false;
            var top=GetAncestor(WindowFromPoint(new PointI{x=(box.l+box.r)/2,y=(box.t+box.b)/2}),2);
            return top!=IntPtr.Zero&&top!=Handle;
        }
        static object Info(){
            return new {edition=Edition,pid=Process.GetCurrentProcess().Id,hwnd="0x"+Handle.ToInt64().ToString("X"),
                isChecked=option.IsChecked,selected=list.SelectedIndex,toggles=toggles,invocations=invocations,
                manual=manual,noops=noops,disabled=blocked,emptyNote=normal.Text.Length==0,
                matchesExample=normal.Text=="后台备注",modal=popup!=null,
                minimized=main.WindowState==WindowState.Minimized,foreground=Handle==GetForegroundWindow(),covered=Covered()};
        }
        static void Command(string line) {
            switch(line) {
                case "close":Output(new {closed=true});Application.Current.Shutdown();return;
                case "replace":
                    int pos=stack.Children.IndexOf(option);
                    stack.Children.RemoveAt(pos);option=NewOption();stack.Children.Insert(pos,option);
                    main.UpdateLayout();break;
                case "mutate":result.Text="已更换布局";break;
                case "minimize":main.WindowState=WindowState.Minimized;break;
                case "modal":Modal();break;
                case "dismiss":if(popup!=null)popup.Close();break;
                case "hang":Output(new {hung=true});Thread.Sleep(7000);return;
                case "probe":break;
                default:Output(new {unknown=true});return;
            }
            Output(Info());
        }
        [STAThread]
        public static void Main(string[] args){
            fixture=args.Length==1&&args[0]=="--fixture";
            if(fixture){
                Console.SetIn(new System.IO.StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false)));
                Console.SetOut(new System.IO.StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
            }
            var app=new Application {ShutdownMode=ShutdownMode.OnMainWindowClose};
            Init();
            main.ContentRendered+=delegate{
                if(!fixture)return;
                Bottom(main);Output(Info());
                var input=new Thread(delegate(){
                    try {
                        for(;;){
                            string line=Console.ReadLine()??"close";
                            app.Dispatcher.Invoke(new Action(delegate{Command(line);}));
                            if(line=="close")break;
                        }
                    }catch{Environment.Exit(0);}
                }){IsBackground=true};input.Start();
                var lease=new Thread(delegate(){Thread.Sleep(180000);Environment.Exit(0);}){IsBackground=true};lease.Start();
            };
            app.Run(main);
        }
    }
}
