using System.Security.Cryptography;
using System.Text;

namespace DshMovie.Desktop;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        try
        {
            string profile = DesktopHost.ProfilePath();
            string instanceKey = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(profile.ToUpperInvariant())));
            using var instance = new Mutex(initiallyOwned: true, @"Local\DshMovie-" + instanceKey, out bool acquired);
            if (!acquired)
            {
                MessageBox.Show("影视客户端已经在运行。", "DSH 影视", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            try
            {
                using var form = new MainForm(new DesktopHost(AppContext.BaseDirectory, profile));
                Application.Run(form);
            }
            finally
            {
                instance.ReleaseMutex();
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "无法打开 DSH 影视", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
