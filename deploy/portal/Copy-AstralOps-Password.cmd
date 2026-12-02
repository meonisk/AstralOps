@echo off
powershell -NoProfile -Command "$s=Get-Content (Join-Path $env:LOCALAPPDATA 'AstralOps/portal.dpapi') -ErrorAction Stop | ConvertTo-SecureString; Set-Clipboard -Value ([Net.NetworkCredential]::new('admin',$s).Password)"
