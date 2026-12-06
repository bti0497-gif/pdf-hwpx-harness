import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

// Use WPF's localized family names: DirectWrite's English names alone
// would incorrectly flag installed Korean fonts such as HY견고딕.
export async function installedFontFamilies() {
    if(process.platform!=='win32'){
        const {GlobalFonts}=await import('@napi-rs/canvas');
        return GlobalFonts.families.map(f=>f.family);
    }
    const script=[
        "$ErrorActionPreference='Stop'",
        '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
        'Add-Type -AssemblyName PresentationCore',
        '[Windows.Media.Fonts]::SystemFontFamilies | ForEach-Object { $_.Source; $_.FamilyNames.Values } | Sort-Object -Unique'
    ].join('\n');
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',
        Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,encoding:'utf8',timeout:30000});
    return stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
}
