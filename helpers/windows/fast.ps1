param([switch]$CompileOnly)
$ErrorActionPreference = 'Stop'
$name = if ([IntPtr]::Size -eq 8) { 'VoicemeeterRemote64.dll' } else { 'VoicemeeterRemote.dll' }
$folders = @()
foreach ($root in @(${env:ProgramFiles(x86)}, $env:ProgramW6432, $env:ProgramFiles)) {
  if ($root) { $folders += Join-Path $root 'VB\Voicemeeter' }
}
$keys = @('HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\VB:Voicemeeter {17359A74-1236-5467}', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\VB:Voicemeeter {17359A74-1236-5467}')
foreach ($key in $keys) {
  $u = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
  if ($u.InstallLocation) { $folders += $u.InstallLocation }
  if ($u.UninstallString -match '^\s*"([^"]+\.exe)"') {
    $folders += Split-Path -Parent $Matches[1]
  } elseif ($u.UninstallString -match '^\s*(.+?\.exe)(?:\s|$)') {
    $folders += Split-Path -Parent $Matches[1]
  }
}
$dll = $folders | ForEach-Object {Join-Path $_ $name} | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} | Select-Object -First 1
if (!$dll) { throw 'Voicemeeter Remote DLL not found; install Voicemeeter Banana.' }
$source = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class FastFaderBridge {
  const string Dll = @"$($dll.Replace('"','""'))";
  [DllImport(Dll)] static extern int VBVMR_Login();
  [DllImport(Dll)] static extern int VBVMR_Logout();
  [DllImport(Dll)] static extern int VBVMR_GetVoicemeeterType(out int type);
  [DllImport(Dll)] static extern int VBVMR_IsParametersDirty();
  [DllImport(Dll, CharSet=CharSet.Ansi)] static extern int VBVMR_GetParameterFloat(string name,out float value);
  [DllImport(Dll, CharSet=CharSet.Ansi)] static extern int VBVMR_SetParameterFloat(string name,float value);
  [DllImport(Dll)] static extern int VBVMR_GetLevel(int type,int channel,out float value);
  static readonly object gate=new object();
  static readonly AutoResetEvent signal=new AutoResetEvent(false);
  static readonly Dictionary<string,float> pending=new Dictionary<string,float>();
  static readonly Dictionary<string,float> known=new Dictionary<string,float>();
  static readonly HashSet<string> allowed=new HashSet<string>();
  static readonly HashSet<string> meters=new HashSet<string>();
  static volatile bool done;
  static TextWriter output;
  static int type=-1;
  static FastFaderBridge() {
    for(int i=0;i<5;i++){allowed.Add("Strip["+i+"]");allowed.Add("Bus["+i+"]");}
  }
  static string F(float v){return v.ToString("0.0###",CultureInfo.InvariantCulture);}
  static void ReadCommands(){
    try {
      using(var input=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8)){
        string line;
        while((line=input.ReadLine())!=null){
          if(line.Length>4096)continue;
          lock(gate){
            if(line.StartsWith("meters=",StringComparison.Ordinal)){
              meters.Clear();
              foreach(string key in line.Substring(7).Split(','))if(allowed.Contains(key))meters.Add(key);
              continue;
            }
            foreach(string item in line.Split(';')){
              string[] pair=item.Split('=');
              float v;
              if(pair.Length==2 && allowed.Contains(pair[0]) && float.TryParse(pair[1],NumberStyles.Float,CultureInfo.InvariantCulture,out v) && !float.IsNaN(v) && !float.IsInfinity(v))
                pending[pair[0]]=Math.Min(12,Math.Max(-60,v));
            }
          }
          signal.Set();
        }
      }
    } finally {done=true;signal.Set();}
  }
  static void ClearPending(){lock(gate){pending.Clear();meters.Clear();}}
  static void WritePending(){
    Dictionary<string,float> batch;
    lock(gate){batch=new Dictionary<string,float>(pending);pending.Clear();}
    if(type!=2)return;
    foreach(var item in batch){
      int rc=VBVMR_SetParameterFloat(item.Key+".Gain",item.Value);
      if(rc!=0)output.WriteLine("{\"refused\":\""+item.Key+"\",\"code\":"+rc+"}");
    }
  }
  static void Snapshot(bool full){
    var changes=new List<string>();
    foreach(string key in allowed){
      float v,old;
      if(VBVMR_GetParameterFloat(key+".Gain",out v)!=0 || float.IsNaN(v)||float.IsInfinity(v))continue;
      if(!full && known.TryGetValue(key,out old) && Math.Abs(old-v)<0.04f)continue;
      known[key]=v;changes.Add("\""+key+"\":"+F(v));
    }
    if(changes.Count>0)output.WriteLine("{\"gains\":{"+String.Join(",",changes.ToArray())+"}}");
  }
  static void ReadMeters(){
    List<string> active;
    lock(gate){active=new List<string>(meters);}
    if(active.Count==0)return;
    var results=new List<string>();
    foreach(string key in active){
      bool strip=key.StartsWith("Strip[",StringComparison.Ordinal);
      int index=int.Parse(key.Substring(strip?6:4,1),CultureInfo.InvariantCulture);
      int start=strip?(index<3?index*2:6+(index-3)*8):index*8;
      int count=strip&&index<3?2:8;
      int kind=strip?1:3; // Banana post-fader inputs, output buses
      float peak=0,v;bool valid=false;
      for(int c=0;c<count;c++){
        if(VBVMR_GetLevel(kind,start+c,out v)==0&&!float.IsNaN(v)&&!float.IsInfinity(v)){valid=true;peak=Math.Max(peak,v);}
      }
      if(valid)results.Add("\""+key+"\":"+F(peak));
    }
    if(results.Count>0)output.WriteLine("{\"peaks\":{"+String.Join(",",results.ToArray())+"}}");
  }
  public static void Run(){
    output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true};
    int login=VBVMR_Login();
    if(login<0)throw new Exception("Remote login failed: "+login);
    var reader=new Thread(ReadCommands){IsBackground=true};reader.Start();
    var clock=Stopwatch.StartNew();
    long nextType=0,nextPoll=0,nextFull=0,nextWrite=0,nextMeter=0;
    try {
      while(!done){
        long t=clock.ElapsedMilliseconds;
        if(t>=nextType){
          int current;
          if(VBVMR_GetVoicemeeterType(out current)!=0 || VBVMR_IsParametersDirty()<0)current=0;
          if(current!=type){
            type=current;known.Clear();ClearPending();
            output.WriteLine("{\"type\":"+type+"}");
            if(type==2){VBVMR_IsParametersDirty();Snapshot(true);}
          }
          nextType=t+500;
        }
        if(t>=nextWrite){WritePending();nextWrite=t+20;}
        if(t>=nextPoll && type==2){
          int dirty=VBVMR_IsParametersDirty();
          if(dirty<0){type=0;known.Clear();ClearPending();output.WriteLine("{\"type\":0}");}
          else if(dirty>0 || t>=nextFull){Snapshot(false);if(t>=nextFull)nextFull=t+250;}
          nextPoll=t+25;
        }
        if(t>=nextMeter&&type==2){ReadMeters();nextMeter=t+50;}
        signal.WaitOne(10);
      }
    } finally {VBVMR_Logout();}
  }
}
"@
Add-Type -TypeDefinition $source -ReferencedAssemblies 'System','System.Core'
if (!$CompileOnly) {[FastFaderBridge]::Run()}


