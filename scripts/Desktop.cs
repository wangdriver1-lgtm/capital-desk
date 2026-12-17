using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;

internal static class Desktop
{
    private const string Address = "http://127.0.0.1:8789/desktop/";
    private static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    private static readonly string Data = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CapitalDesk", "Data");

    private static Process StartServer()
    {
        var start = new ProcessStartInfo {
            FileName = Path.Combine(Root, "node.exe"),
            Arguments = "\"" + Path.Combine(Root, "server.mjs") + "\"",
            WorkingDirectory = Data,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true
        };
        var env = start.EnvironmentVariables;
        env["CAPITAL_DESKTOP"] = "1";
        env["CAPITAL_DATA_DIR"] = Data;
        env["CAPITAL_PYTHON"] = Path.Combine(Root, @"python\python.exe");
        env["PORT"] = "8789";
        env.Remove("NODE_OPTIONS");
        env.Remove("NODE_PATH");
        env.Remove("SKCOM_DLL");
        env.Remove("CAPITAL_PORTABLE");
        string sdk = Path.Combine(Root, @"sdk\SKCOM.dll");
        if (File.Exists(sdk))
        {
            env["CAPITAL_PORTABLE"] = "1";
            env["SKCOM_DLL"] = sdk;
        }
        return Process.Start(start);
    }

    private static bool Ready()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Address + "ready");
            req.Timeout = 500;
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            using (var response = req.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream()))
                return reader.ReadToEnd() == "{\"application\":\"capital-desk\",\"protocol\":1}";
        }
        catch (WebException) { return false; }
    }

    private static void Open()
    {
        for (int i = 0; i < 30; i++)
        {
            if (Ready())
            {
                Process.Start(Address + "open");
                return;
            }
            Thread.Sleep(250);
        }
        MessageBox.Show("工作台啟動失敗，請確認 8789 連接埠與本機資料夾是否可用。", "Capital Desk");
    }

    private static int Main(string[] args)
    {
        bool background = Array.IndexOf(args, "--background") >= 0;
        string name = @"Local\CapitalDesk-" + WindowsIdentity.GetCurrent().User.Value;
        bool owner;
        using (var mutex = new Mutex(true, name, out owner))
        using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset, name + "-Stop"))
        {
            if (Array.IndexOf(args, "--stop") >= 0)
            {
                if (owner) return 0;
                stop.Set();
                try { return mutex.WaitOne(15000) ? 0 : 1; }
                catch (AbandonedMutexException) { return 0; }
            }
            if (!owner)
            {
                if (!background) Open();
                return 0;
            }
            try
            {
                Directory.CreateDirectory(Data);
                using (var server = StartServer())
                {
                    if (!background) Open();
                    while (!server.HasExited)
                    {
                        if (!stop.WaitOne(1000)) continue;
                        server.StandardInput.Close();
                        if (!server.WaitForExit(12000)) return 1;
                        break;
                    }
                    return server.ExitCode;
                }
            }
            catch (Exception ex)
            {
                if (!background) MessageBox.Show(ex.Message, "Capital Desk");
                return 1;
            }
            finally { mutex.ReleaseMutex(); }
        }
    }
}
