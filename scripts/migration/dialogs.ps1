Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

function Show-MigrationForm($Title, $Fields, $Help, $Buttons, $Link = '') {
    $height = 146 + 42 * @($Fields).Count
    if ($Link) { $height += 28 }
    $form = New-Object Windows.Forms.Form -Property @{
        Text = $Title; StartPosition = 'CenterScreen'; AutoScaleMode = 'Dpi'
        FormBorderStyle = 'FixedDialog'; MinimizeBox = $false; MaximizeBox = $false
        ClientSize = [Drawing.Size]::new(610, $height)
    }
    $inputs = @{}
    $y = 14
    foreach ($field in $Fields) {
        $label = New-Object Windows.Forms.Label -Property @{ Text = $field.Label; AutoSize = $true; Left = 15; Top = ($y + 4) }
        $input = New-Object Windows.Forms.TextBox -Property @{ Text = [string]$field.Value; Left = 195; Top = $y; Width = 395 }
        if ($field.Secret) { $input.UseSystemPasswordChar = $true }
        $form.Controls.Add($label)
        $form.Controls.Add($input)
        $inputs[$field.Key] = $input
        $y += 42
    }
    $note = New-Object Windows.Forms.Label -Property @{ Text = $Help; Left = 15; Top = $y; Width = 575; Height = 77 }
    $form.Controls.Add($note)
    $y += 82
    if ($Link) {
        $guide = New-Object Windows.Forms.LinkLabel -Property @{ Text = '打开 OpenList 官方获取说明'; Left = 15; Top = $y; Width = 350 }
        $guide.Tag = $Link
        $guide.Add_LinkClicked({ Start-Process -FilePath $this.Tag })
        $form.Controls.Add($guide)
        $y += 26
    }
    $x = 15
    foreach ($item in $Buttons) {
        $button = New-Object Windows.Forms.Button -Property @{ Text = $item.Label; Left = $x; Top = $y; Width = 177; Height = 32; Tag = $item.Value }
        $button.Add_Click({ $this.FindForm().Tag = $this.Tag; $this.FindForm().Close() })
        $form.Controls.Add($button)
        if (!$form.AcceptButton) { $form.AcceptButton = $button }
        $x += 192
    }
    try {
        [void]$form.ShowDialog()
        $values = @{}
        foreach ($key in $inputs.Keys) { $values[$key] = $inputs[$key].Text.Trim() }
        return @{ Choice = [string]$form.Tag; Values = $values }
    } finally { $form.Dispose() }
}

function Show-CloudFields([string]$Provider, [string]$ErrorText = '', [hashtable]$Previous = @{}) {
    $baidu = $Provider -eq 'baidu'
    $name = if ($baidu) { '百度网盘' } else { '夸克网盘' }
    $path = if ($baidu) { '/video' } else { '/影视资源' }
    $fields = @(@{ Key = 'mount'; Label = 'OpenList 挂载路径'; Value = "/$Provider" },
        @{ Key = 'library'; Label = '网盘内入库目录'; Value = $path })
    if ($baidu) {
        $fields += @(@{ Key = 'client_id'; Label = 'OAuth Client ID' },
            @{ Key = 'client_secret'; Label = 'OAuth Client Secret'; Secret = $true },
            @{ Key = 'refresh_token'; Label = 'OAuth Refresh Token'; Secret = $true })
        $help = '在百度开放平台创建应用，按下面说明用 OpenList 令牌工具完成百度授权，复制应用 ID、密钥和刷新令牌。'
        $link = 'https://doc.oplist.org/guide/drivers/baidu'
    } else {
        $fields += @{ Key = 'cookie'; Label = '夸克 Cookie'; Secret = $true }
        $help = '在浏览器登录自己的夸克网盘，按下面说明打开开发者工具的「网络」，从发给夸克网盘的请求头复制 Cookie。'
        $link = 'https://doc.oplist.org/guide/drivers/quark'
    }
    foreach ($field in $fields) {
        if ($Previous.ContainsKey($field.Key)) { $field.Value = $Previous[$field.Key] }
    }
    if ($ErrorText) { $help = "$ErrorText`n$help" }
    Show-MigrationForm $name $fields $help @(@{Label='保存并测试';Value='save'},@{Label='稍后继续';Value='cancel'}) $link
}
