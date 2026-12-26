// Foreground observation harness only. Not bundled into the MCP plugin.
// All generated characters are inserted into this process's own TextBox.
// No keyboard messages, hooks, clipboard or global input synthesis.
using System;
using System.Diagnostics;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;

class InputProbe : Form {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetFocus();
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point pt);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput data);
    [StructLayout(LayoutKind.Sequential)] struct LastInput {public uint cb,tick;}
    readonly TextBox editor=new TextBox{Multiline=true,Left=15,Top=73,Width=442,Height=144,TabIndex=0};
    readonly TextBox alternate=new TextBox{Left=15,Top=237,Width=442,TabIndex=1,Text="焦点变化测试区",ReadOnly=true};
    readonly Timer timer=new Timer{Interval=10};
    readonly Stopwatch watch=Stopwatch.StartNew();
    readonly StringBuilder planned=new StringBuilder();
    bool measuring,ready;
    int samples,foregroundMisses,focusMisses,cursorChanges,activationLosses,edits,contentMisses;
    Point start,last;
    long next;
    static int Idle(){
        var info=new LastInput{cb=(uint)Marshal.SizeOf(typeof(LastInput))};
        if(!GetLastInputInfo(ref info))return 0;
        return (int)Math.Min((long)unchecked((uint)Environment.TickCount-info.tick),Int32.MaxValue);
    }
    static void Say(object report) {
        Console.WriteLine(new JavaScriptSerializer().Serialize(report));
        Console.Out.Flush();
    }
    InputProbe(){
        Text="Windows Live · 前台输入验收";
        StartPosition=FormStartPosition.Manual;
        Left=36;Top=44;ClientSize=new Size(476,287);
        Font=new Font("Microsoft YaHei UI",10);
        BackColor=Color.White;
        Controls.Add(new Label{Text="Codex 正在验收 Windows Live，约 6 秒后自动关闭\r\n固定样文只写入本窗口。按键或关闭窗口可中止。",
            Left=15,Top=12,AutoSize=true,ForeColor=Color.FromArgb(11,72,93)});
        Controls.Add(editor);Controls.Add(alternate);
        KeyPreview=true;
        KeyDown+=delegate(object sender,KeyEventArgs e){e.SuppressKeyPress=true;Close();};
        Deactivate+=delegate{if(measuring)activationLosses++;};
        Shown+=delegate{
            if(GetForegroundWindow()==Handle)editor.Focus();
            timer.Start();
            var reader=new System.Threading.Thread(delegate(){
                try{
                    for(;;){
                        string line=Console.ReadLine()??"close";
                        Invoke(new Action(delegate{Command(line);}));
                        if(line=="close")break;
                    }
                }catch{Environment.Exit(0);}
            }){IsBackground=true};reader.Start();
        };
        timer.Tick+=delegate{
            if(watch.ElapsedMilliseconds>150000){Close();return;}
            if(!ready&&watch.ElapsedMilliseconds>400){
                if(GetForegroundWindow()==Handle&&!editor.Focused)editor.Focus();
                Say(new {ready=Foreground(),foreground=GetForegroundWindow()==Handle});
                ready=true;
            }
            if(measuring)Sample();
        };
    }
    bool Foreground(){return GetForegroundWindow()==Handle&&GetFocus()==editor.Handle&&editor.Focused;}
    void Sample(){
        samples++;
        if(GetForegroundWindow()!=Handle)foregroundMisses++;
        if(GetFocus()!=editor.Handle||!editor.Focused)focusMisses++;
        if(!GetCursorPos(out last)||last!=start)cursorChanges++;
        if(watch.ElapsedMilliseconds>=next && Foreground()){
            var s="前台输入 abc。"[edits%9].ToString();
            editor.SelectionStart=editor.TextLength;
            editor.SelectedText=s;
            planned.Append(s);edits++;
            next=watch.ElapsedMilliseconds+85;
        }
        if(editor.Text!=planned.ToString())contentMisses++;
    }
    void Command(string line){
        if(line=="close"){Close();return;}
        if(line=="shift"&&GetForegroundWindow()==Handle){alternate.Focus();Say(new {shifted=alternate.Focused});return;}
        if(line=="start"){
            if(!Foreground()||!GetCursorPos(out start)){Say(new {started=false});return;}
            measuring=true;Sample();Say(new {started=true});return;
        }
        if(line=="finish"&&measuring){
            Sample();measuring=false;
            Say(new {samples=samples,foregroundMisses=foregroundMisses,focusMisses=focusMisses,
                cursorStart=new int[]{start.X,start.Y},cursorEnd=new int[]{last.X,last.Y},cursorChanges=cursorChanges,
                deactivations=activationLosses,edits=edits,contentMisses=contentMisses,exactText=editor.Text==planned.ToString(),
                length=editor.TextLength,foreground=Foreground()});return;
        }
        Say(new {foreground=Foreground()});
    }
    [STAThread] static void Main(string[] args) {
        Console.SetIn(new System.IO.StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false)));
        Console.SetOut(new System.IO.StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
        if(args.Length==1&&(args[0]=="--await-quiet"||args[0]=="--await-idle")){
            int threshold=args[0]=="--await-idle"?60000:15000;
            var deadline=Stopwatch.StartNew();
            while(Idle()<threshold&&deadline.ElapsedMilliseconds<1800000)System.Threading.Thread.Sleep(500);
            Say(new {quiet=Idle()>=threshold});return;
        }
        int idle=Idle();
        if(args.Length!=1||args[0]!="--observe"){Say(new {idleMs=idle});return;}
        if(idle<12000){Say(new {ready=false,userActive=true});return;}
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new InputProbe());
    }
}
