// Compile against this computer's Windows UI Automation COM type library.
// REGKIND_NONE prevents registration. No SDK install or registry changes.
using System;
using System.IO;
using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.InteropServices;

class Import : ITypeLibImporterNotifySink {
    [DllImport("oleaut32.dll",CharSet=CharSet.Unicode,PreserveSig=false)]
    static extern void LoadTypeLibEx(string file,int kind,out System.Runtime.InteropServices.ComTypes.ITypeLib typeLib);
    public void ReportEvent(ImporterEventKind kind,int code,string msg){
        if(kind==ImporterEventKind.ERROR_REFTOINVALIDTYPELIB)throw new InvalidOperationException("Invalid type library");
    }
    public Assembly ResolveRef(object other){throw new InvalidOperationException("Unexpected type reference");}
    static void Main(string[] args){
        System.Runtime.InteropServices.ComTypes.ITypeLib lib;
        LoadTypeLibEx(Path.Combine(Environment.SystemDirectory,"UIAutomationCore.dll"),2,out lib);
        string dest=Path.GetFullPath(args[0]);
        var asm=new TypeLibConverter().ConvertTypeLibToAssembly(lib,dest,TypeLibImporterFlags.TransformDispRetVals,
            new Import(),null,null,"WinUIA",null);
        asm.Save(Path.GetFileName(dest));
    }
}
