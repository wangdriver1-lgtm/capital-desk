using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;

internal static class Portable
{
    private static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        bool check = Array.IndexOf(args, "--self-test") >= 0;
        bool open = Array.IndexOf(args, "--no-open") < 0;
        string root = Path.Combine(Path.GetTempPath(), "CapitalDesk-" + Guid.NewGuid().ToString("N"));
        try
        {
            Console.WriteLine("群益工作台正在準備內建執行環境…");
            Directory.CreateDirectory(root);
            var assembly = Assembly.GetExecutingAssembly();
            using (var stream = assembly.GetManifestResourceStream("workspace.zip"))
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                zip.ExtractToDirectory(root);

            string python = Path.Combine(root, @"python\python.exe");
            string data = Path.Combine(Path.GetDirectoryName(assembly.Location), "CapitalDesk-Data");
            var start = new ProcessStartInfo {
                FileName = check ? python : Path.Combine(root, "node.exe"),
                Arguments = check ? "-B portable-check.py" : (open ? "server.mjs --open" : "server.mjs"),
                WorkingDirectory = root,
                UseShellExecute = false
            };
            var env = start.EnvironmentVariables;
            env["CAPITAL_PORTABLE"] = "1";
            env["CAPITAL_PYTHON"] = python;
            env["SKCOM_DLL"] = Path.Combine(root, @"sdk\SKCOM.dll");
            env["CAPITAL_DATA_DIR"] = data;
            env["PORT"] = "8788";
            env["PATH"] = root + ";" + Path.Combine(root, "sdk") + ";" + Environment.SystemDirectory
                + ";" + Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            env.Remove("NODE_OPTIONS");
            env.Remove("NODE_PATH");
            if (!check)
            {
                Directory.CreateDirectory(data);
                Console.WriteLine("請保持視窗開啟，按 Ctrl+C 結束。資料儲存在 EXE 旁的 CapitalDesk-Data。");
            }
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };
            using (var child = Process.Start(start))
            {
                child.WaitForExit();
                if (child.ExitCode != 0 && !check && open)
                    WaitForUser();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            if (!check && open) WaitForUser();
            return 1;
        }
        finally
        {
            try { if (Directory.Exists(root)) Directory.Delete(root, true); }
            catch (IOException) { Console.Error.WriteLine("暫存檔仍在使用中。"); }
            catch (UnauthorizedAccessException) { Console.Error.WriteLine("暫存檔無法清理。"); }
        }
    }

    private static void WaitForUser()
    {
        Console.WriteLine("啟動失敗，按 Enter 關閉。");
        Console.ReadLine();
    }
}
