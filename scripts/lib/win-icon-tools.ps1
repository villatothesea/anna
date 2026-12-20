<#
.SYNOPSIS
  Shared Windows PE icon embedding, binary verification, and Shell icon-cache refresh helpers.

.DESCRIPTION
  Provides three reusable functions dot-sourced by package-portable.ps1, launch-v2-dev.ps1,
  upgrade-portable.ps1, and rollback-portable.ps1:
    1. Embed-WindowsIcon: clears any pre-existing RT_ICON / RT_GROUP_ICON resources, then embeds
       all 14 frames from a multi-DPI .ico file into RT_GROUP_ICON #1 / RT_ICON #1..#14 using
       standard 32-bit uncompressed BGRA DIBs for <= 64px (matching Explorer / Task Manager native
       PE format) and lossless PNG for >= 128px.
    2. Assert-EmbeddedWindowsIcon: reads back the embedded PE icon resources via LoadLibraryExW,
       LoadImageW, and PrivateExtractIconsW and asserts frame count, DIB/PNG format, opaque Nord
       Light (#ECEFF4) background tile, and crisp dark (#2E3440) glyph pixels.
    3. Refresh-WindowsShellIconCache: notifies Windows Explorer / Task Manager / pinned taskbar
       shortcuts via SHChangeNotify (SHCNE_UPDATEITEM / SHCNE_UPDATEDIR / SHCNE_ASSOCCHANGED)
       plus silent headless `ie4uinit.exe -show` so in-place EXE updates take effect immediately.
#>

$script:AnnaWinIconToolsCs = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class AnnaPeIconTools {
  private const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
  private const uint LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x00000020;
  private const uint IMAGE_ICON = 1;
  private const uint SHCNE_UPDATEITEM = 0x00002000;
  private const uint SHCNE_UPDATEDIR = 0x00001000;
  private const uint SHCNE_ASSOCCHANGED = 0x08000000;
  private const uint SHCNF_IDLIST = 0x0000;
  private const uint SHCNF_PATHW = 0x0005;
  private const uint SHCNF_FLUSH = 0x1000;
  private const uint SHCNF_FLUSHNOWAIT = 0x2000;

  private delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
  private delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, ushort wIDLanguage, IntPtr lParam);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern IntPtr LoadLibraryExW(string lpLibFileName, IntPtr hFile, uint dwFlags);

  [DllImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool FreeLibrary(IntPtr hModule);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool EnumResourceNamesW(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpEnumFunc, IntPtr lParam);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool EnumResourceLanguagesW(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, EnumResLangProc lpEnumFunc, IntPtr lParam);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern IntPtr FindResourceExW(IntPtr hModule, IntPtr lpType, IntPtr lpName, ushort wLanguage);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern uint SizeofResource(IntPtr hModule, IntPtr hResInfo);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr LoadResource(IntPtr hModule, IntPtr hResInfo);

  [DllImport("kernel32.dll")]
  private static extern IntPtr LockResource(IntPtr hResData);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern IntPtr BeginUpdateResourceW(string pFileName, [MarshalAs(UnmanagedType.Bool)] bool bDeleteExistingResources);

  [DllImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

  [DllImport("kernel32.dll", EntryPoint = "UpdateResourceW", SetLastError = true, CharSet = CharSet.Unicode)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool UpdateResourceStrW(IntPtr hUpdate, IntPtr lpType, string lpName, ushort wLanguage, byte[] lpData, uint cbData);

  [DllImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool EndUpdateResourceW(IntPtr hUpdate, [MarshalAs(UnmanagedType.Bool)] bool fDiscard);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr LoadImageW(IntPtr hInst, IntPtr lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern uint PrivateExtractIconsW(string szFileName, int nIconIndex, int cxIcon, int cyIcon, IntPtr[] phicon, uint[] piconid, uint nIcons, uint flags);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool DestroyIcon(IntPtr hIcon);

  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  private static extern void SHChangeNotify(uint wEventId, uint uFlags, string dwItem1, IntPtr dwItem2);

  [DllImport("shell32.dll", EntryPoint = "SHChangeNotify")]
  private static extern void SHChangeNotifyPtr(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

  private struct ExistingRes {
    public IntPtr Type;
    public bool IsIntName;
    public IntPtr IntName;
    public string StrName;
    public ushort Lang;
  }

  private static bool IsIntResource(IntPtr value) {
    return ((ulong)value.ToInt64() >> 16) == 0;
  }

  private static bool IsPngBytes(byte[] bytes) {
    return bytes != null && bytes.Length >= 8 &&
      bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
      bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A;
  }

  private static byte[] ConvertPngTo32BitIconDib(byte[] pngBytes, int expectedW, int expectedH) {
    using (var ms = new MemoryStream(pngBytes))
    using (var srcBmp = new Bitmap(ms)) {
      int w = srcBmp.Width;
      int h = srcBmp.Height;
      if (w != expectedW || h != expectedH) {
        throw new InvalidDataException(string.Format("ICO frame dimension mismatch: header={0}x{1}, PNG={2}x{3}", expectedW, expectedH, w, h));
      }

      int xorBytes = w * h * 4;
      int andStride = ((w + 31) / 32) * 4;
      int andBytes = andStride * h;
      byte[] dib = new byte[40 + xorBytes + andBytes];

      // BITMAPINFOHEADER (40 bytes): biHeight is 2*h (XOR color image + 1bpp AND mask)
      Buffer.BlockCopy(BitConverter.GetBytes((uint)40), 0, dib, 0, 4);
      Buffer.BlockCopy(BitConverter.GetBytes((int)w), 0, dib, 4, 4);
      Buffer.BlockCopy(BitConverter.GetBytes((int)(h * 2)), 0, dib, 8, 4);
      Buffer.BlockCopy(BitConverter.GetBytes((ushort)1), 0, dib, 12, 2);
      Buffer.BlockCopy(BitConverter.GetBytes((ushort)32), 0, dib, 14, 2);
      Buffer.BlockCopy(BitConverter.GetBytes((uint)0), 0, dib, 16, 4); // BI_RGB
      Buffer.BlockCopy(BitConverter.GetBytes((uint)(xorBytes + andBytes)), 0, dib, 20, 4);

      using (var argb = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
        using (var g = Graphics.FromImage(argb)) {
          g.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceCopy;
          g.DrawImage(srcBmp, 0, 0, w, h);
        }
        var rect = new Rectangle(0, 0, w, h);
        BitmapData data = argb.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try {
          int srcStride = data.Stride;
          byte[] srcBuf = new byte[srcStride * h];
          Marshal.Copy(data.Scan0, srcBuf, 0, srcBuf.Length);

          int xorBase = 40;
          int andBase = 40 + xorBytes;
          for (int y = 0; y < h; y++) {
            // DIB rows are stored bottom-up
            int srcY = h - 1 - y;
            int srcRow = srcY * srcStride;
            int dstXorRow = xorBase + y * w * 4;
            int dstAndRow = andBase + y * andStride;
            for (int x = 0; x < w; x++) {
              int sp = srcRow + x * 4;
              int dp = dstXorRow + x * 4;
              byte b = srcBuf[sp];
              byte gCh = srcBuf[sp + 1];
              byte r = srcBuf[sp + 2];
              byte a = srcBuf[sp + 3];
              dib[dp] = b;
              dib[dp + 1] = gCh;
              dib[dp + 2] = r;
              dib[dp + 3] = a;
              if (a == 0) {
                dib[dstAndRow + (x >> 3)] |= (byte)(0x80 >> (x & 7));
              }
            }
          }
        } finally {
          argb.UnlockBits(data);
        }
      }
      return dib;
    }
  }

  private static List<ExistingRes> CollectExistingIconResources(string exePath) {
    var list = new List<ExistingRes>();
    IntPtr hMod = LoadLibraryExW(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
    if (hMod == IntPtr.Zero) return list;
    try {
      foreach (IntPtr resType in new[] { (IntPtr)3, (IntPtr)14 }) {
        EnumResourceNamesW(hMod, resType, (mod, type, name, lParam) => {
          bool isInt = IsIntResource(name);
          string strName = isInt ? null : Marshal.PtrToStringUni(name);
          EnumResourceLanguagesW(mod, type, name, (m2, t2, n2, lang, lp2) => {
            list.Add(new ExistingRes {
              Type = type,
              IsIntName = isInt,
              IntName = isInt ? name : IntPtr.Zero,
              StrName = strName,
              Lang = lang
            });
            return true;
          }, IntPtr.Zero);
          return true;
        }, IntPtr.Zero);
      }
    } finally {
      FreeLibrary(hMod);
    }
    return list;
  }

  public static void Embed(string exePath, string icoPath) {
    byte[] ico = File.ReadAllBytes(icoPath);
    if (ico.Length < 22) throw new InvalidDataException("Invalid .ico file");
    ushort count = BitConverter.ToUInt16(ico, 4);
    if (count == 0 || 6 + count * 16 > ico.Length) throw new InvalidDataException("Malformed .ico header");

    // Clear any pre-existing RT_ICON / RT_GROUP_ICON entries (e.g. nsh/winres defaults under
    // lang=1033 or string names) so Task Manager & Explorer always pick our 14-frame icon.
    var existing = CollectExistingIconResources(exePath);

    IntPtr hUpdate = BeginUpdateResourceW(exePath, false);
    if (hUpdate == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());

    bool ok = false;
    try {
      foreach (var res in existing) {
        if (res.IsIntName) {
          UpdateResourceW(hUpdate, res.Type, res.IntName, res.Lang, null, 0);
        } else if (res.StrName != null) {
          UpdateResourceStrW(hUpdate, res.Type, res.StrName, res.Lang, null, 0);
        }
      }

      byte[] grp = new byte[6 + count * 14];
      Buffer.BlockCopy(ico, 0, grp, 0, 6);
      for (int i = 0; i < count; i++) {
        int srcOff = 6 + i * 16;
        int dstOff = 6 + i * 14;
        int w = ico[srcOff] == 0 ? 256 : ico[srcOff];
        int h = ico[srcOff + 1] == 0 ? 256 : ico[srcOff + 1];
        uint origBytes = BitConverter.ToUInt32(ico, srcOff + 8);
        uint imageOffset = BitConverter.ToUInt32(ico, srcOff + 12);
        ushort iconId = (ushort)(i + 1);

        byte[] rawFrame = new byte[origBytes];
        Buffer.BlockCopy(ico, (int)imageOffset, rawFrame, 0, (int)origBytes);

        // Standard Windows PE convention (matching taskmgr.exe / explorer.exe / rc.exe):
        // <= 64px frames use uncompressed 32-bit BI_RGB DIB; >= 128px frames stay PNG.
        byte[] peFrame = (w <= 64 && h <= 64 && IsPngBytes(rawFrame))
          ? ConvertPngTo32BitIconDib(rawFrame, w, h)
          : rawFrame;

        if (!UpdateResourceW(hUpdate, (IntPtr)3, (IntPtr)iconId, 0, peFrame, (uint)peFrame.Length)) {
          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }

        grp[dstOff] = ico[srcOff];         // bWidth
        grp[dstOff + 1] = ico[srcOff + 1]; // bHeight
        grp[dstOff + 2] = 0;               // bColorCount
        grp[dstOff + 3] = 0;               // bReserved
        grp[dstOff + 4] = 1;               // wPlanes (lo)
        grp[dstOff + 5] = 0;               // wPlanes (hi)
        grp[dstOff + 6] = 32;              // wBitCount (lo)
        grp[dstOff + 7] = 0;               // wBitCount (hi)
        Buffer.BlockCopy(BitConverter.GetBytes((uint)peFrame.Length), 0, grp, dstOff + 8, 4);
        Buffer.BlockCopy(BitConverter.GetBytes(iconId), 0, grp, dstOff + 12, 2);
      }

      if (!UpdateResourceW(hUpdate, (IntPtr)14, (IntPtr)1, 0, grp, (uint)grp.Length)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      }
      ok = true;
    } finally {
      if (!EndUpdateResourceW(hUpdate, !ok) && ok) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      }
    }
  }

  private static void AssertBitmapNordLight(string label, Bitmap bmp, int expectedSize, bool requireNordLightTile) {
    if (bmp.Width != expectedSize || bmp.Height != expectedSize) {
      throw new InvalidDataException(string.Format("{0}: expected {1}x{1}, got {2}x{3}", label, expectedSize, bmp.Width, bmp.Height));
    }
    Color tl = bmp.GetPixel(0, 0);
    Color tr = bmp.GetPixel(bmp.Width - 1, 0);
    Color bl = bmp.GetPixel(0, bmp.Height - 1);
    Color br = bmp.GetPixel(bmp.Width - 1, bmp.Height - 1);
    Color topCenter = bmp.GetPixel(bmp.Width / 2, 1);
    Color leftCenter = bmp.GetPixel(1, bmp.Height / 2);
    int darkGlyph = 0;
    int lightTile = 0;
    int transparent = 0;
    for (int y = 0; y < bmp.Height; y++) {
      for (int x = 0; x < bmp.Width; x++) {
        Color c = bmp.GetPixel(x, y);
        if (c.A < 16) transparent++;
        else if (c.A == 255 && c.R <= 0x45 && c.G <= 0x4B && c.B <= 0x58) darkGlyph++;
        else if (c.A == 255 && c.R >= 0xE2 && c.G >= 0xE5 && c.B >= 0xEA) lightTile++;
      }
    }
    if (requireNordLightTile) {
      if (tl.A >= 32 || tr.A >= 32 || bl.A >= 32 || br.A >= 32) {
        throw new InvalidDataException(string.Format(
          "{0}: expected rounded transparent corners (A<32), got TL={1} TR={2} BL={3} BR={4}",
          label, tl.A, tr.A, bl.A, br.A));
      }
      if (topCenter.A != 255 || topCenter.R < 0xE2 || topCenter.G < 0xE5 || topCenter.B < 0xEA) {
        throw new InvalidDataException(string.Format(
          "{0}: top-center interior pixel must be opaque Nord Light (#ECEFF4), got ({1:X2},{2:X2},{3:X2},A={4})",
          label, topCenter.R, topCenter.G, topCenter.B, topCenter.A));
      }
      if (leftCenter.A != 255 || leftCenter.R < 0xE2 || leftCenter.G < 0xE5 || leftCenter.B < 0xEA) {
        throw new InvalidDataException(string.Format(
          "{0}: left-center interior pixel must be opaque Nord Light (#ECEFF4), got ({1:X2},{2:X2},{3:X2},A={4})",
          label, leftCenter.R, leftCenter.G, leftCenter.B, leftCenter.A));
      }
      int maxCornerTransparent = Math.Max(16, (int)(expectedSize * expectedSize * 0.12));
      if (transparent < 4 || transparent > maxCornerTransparent) {
        throw new InvalidDataException(string.Format(
          "{0}: expected rounded Nord Light tile (transparent corners 4..{1}), found {2}",
          label, maxCornerTransparent, transparent));
      }
      if (lightTile < expectedSize * 2) {
        throw new InvalidDataException(string.Format("{0}: insufficient light tile pixels ({1})", label, lightTile));
      }
    }
    if (darkGlyph < expectedSize * 2) {
      throw new InvalidDataException(string.Format("{0}: insufficient dark glyph pixels ({1})", label, darkGlyph));
    }
  }

  public static string VerifyEmbedded(string exePath, int[] expectedSizes, int[] checkRenderSizes, bool requireNordLightTile) {
    IntPtr hMod = LoadLibraryExW(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
    if (hMod == IntPtr.Zero) {
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "LoadLibraryExW failed for " + exePath);
    }
    int dibCount = 0;
    int pngCount = 0;
    try {
      var groupNames = new List<string>();
      EnumResourceNamesW(hMod, (IntPtr)14, (m, t, n, lp) => {
        groupNames.Add(IsIntResource(n) ? ("#" + n.ToInt64()) : Marshal.PtrToStringUni(n));
        return true;
      }, IntPtr.Zero);
      if (groupNames.Count != 1 || groupNames[0] != "#1") {
        throw new InvalidDataException("Expected single RT_GROUP_ICON #1, found: " + string.Join(", ", groupNames));
      }

      IntPtr hGrp = FindResourceExW(hMod, (IntPtr)14, (IntPtr)1, 0);
      if (hGrp == IntPtr.Zero) throw new InvalidDataException("RT_GROUP_ICON #1 (lang=0) missing in " + exePath);
      uint grpSize = SizeofResource(hMod, hGrp);
      byte[] grp = new byte[grpSize];
      Marshal.Copy(LockResource(LoadResource(hMod, hGrp)), grp, 0, (int)grpSize);
      ushort cnt = BitConverter.ToUInt16(grp, 4);
      if (cnt != expectedSizes.Length) {
        throw new InvalidDataException(string.Format("Expected {0} RT_GROUP_ICON entries, found {1}", expectedSizes.Length, cnt));
      }

      for (int i = 0; i < cnt; i++) {
        int o = 6 + i * 14;
        int w = grp[o] == 0 ? 256 : grp[o];
        int h = grp[o + 1] == 0 ? 256 : grp[o + 1];
        ushort id = BitConverter.ToUInt16(grp, o + 12);
        if (w != expectedSizes[i] || h != expectedSizes[i]) {
          throw new InvalidDataException(string.Format("Frame {0} expected {1}x{1}, got {2}x{3}", i, expectedSizes[i], w, h));
        }

        IntPtr hIconRes = FindResourceExW(hMod, (IntPtr)3, (IntPtr)id, 0);
        if (hIconRes == IntPtr.Zero) throw new InvalidDataException("Missing RT_ICON #" + id);
        uint rSize = SizeofResource(hMod, hIconRes);
        byte[] rData = new byte[rSize];
        Marshal.Copy(LockResource(LoadResource(hMod, hIconRes)), rData, 0, (int)rSize);

        if (w <= 64) {
          if (rData.Length < 40 || BitConverter.ToUInt32(rData, 0) != 40 ||
              BitConverter.ToInt32(rData, 4) != w || BitConverter.ToInt32(rData, 8) != h * 2 ||
              BitConverter.ToUInt16(rData, 14) != 32) {
            throw new InvalidDataException(string.Format("RT_ICON #{0} ({1}x{1}) is not a valid 32-bit DIB", id, w));
          }
          dibCount++;
        } else {
          if (!IsPngBytes(rData)) {
            throw new InvalidDataException(string.Format("RT_ICON #{0} ({1}x{1}) expected PNG payload", id, w));
          }
          pngCount++;
        }
      }

      foreach (int sz in checkRenderSizes) {
        IntPtr hIcon = LoadImageW(hMod, (IntPtr)1, IMAGE_ICON, sz, sz, 0);
        if (hIcon == IntPtr.Zero) {
          throw new InvalidDataException("LoadImageW failed for size " + sz);
        }
        try {
          using (var ic = Icon.FromHandle(hIcon))
          using (var bmp = ic.ToBitmap()) {
            AssertBitmapNordLight("LoadImageW(" + sz + ")", bmp, sz, requireNordLightTile);
          }
        } finally {
          DestroyIcon(hIcon);
        }
      }
    } finally {
      FreeLibrary(hMod);
    }

    foreach (int sz in checkRenderSizes) {
      IntPtr[] icons = new IntPtr[1];
      uint[] ids = new uint[1];
      uint n = PrivateExtractIconsW(exePath, 0, sz, sz, icons, ids, 1, 0);
      if (n == 0 || icons[0] == IntPtr.Zero) {
        throw new InvalidDataException("PrivateExtractIconsW failed for size " + sz);
      }
      try {
        using (var ic = Icon.FromHandle(icons[0]))
        using (var bmp = ic.ToBitmap()) {
          AssertBitmapNordLight("PrivateExtractIconsW(" + sz + ")", bmp, sz, requireNordLightTile);
        }
      } finally {
        DestroyIcon(icons[0]);
      }
    }

    return string.Format("verified {0} frames ({1} DIB <=64px, {2} PNG >=128px; LoadImageW + PrivateExtractIconsW OK)",
      expectedSizes.Length, dibCount, pngCount);
  }

  public static void NotifyShellIconUpdated(string exePath, string installDir, string[] shortcutPaths) {
    if (!string.IsNullOrWhiteSpace(exePath)) {
      SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, exePath, IntPtr.Zero);
    }
    if (!string.IsNullOrWhiteSpace(installDir)) {
      SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, installDir, IntPtr.Zero);
    }
    if (shortcutPaths != null) {
      foreach (string lnk in shortcutPaths) {
        if (!string.IsNullOrWhiteSpace(lnk)) {
          SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, lnk, IntPtr.Zero);
        }
      }
    }
    SHChangeNotifyPtr(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH, IntPtr.Zero, IntPtr.Zero);
  }
}
'@

function Initialize-AnnaWinIconTools {
  if (-not ("AnnaPeIconTools" -as [type])) {
    Add-Type -AssemblyName System.Drawing
    Add-Type -TypeDefinition $script:AnnaWinIconToolsCs -Language CSharp -ReferencedAssemblies @("System.Drawing.dll")
  }
}

function Embed-WindowsIcon {
  param(
    [Parameter(Mandatory = $true)][string]$ExePath,
    [Parameter(Mandatory = $true)][string]$IcoPath
  )
  Initialize-AnnaWinIconTools
  [AnnaPeIconTools]::Embed($ExePath, $IcoPath)
}

function Assert-EmbeddedWindowsIcon {
  param(
    [Parameter(Mandatory = $true)][string]$ExePath,
    [int[]]$ExpectedSizes = @(16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64, 128, 256),
    [int[]]$CheckRenderSizes = @(16, 24, 30, 32, 36, 48, 256),
    [bool]$RequireNordLightTile = $true
  )
  Initialize-AnnaWinIconTools
  return [AnnaPeIconTools]::VerifyEmbedded($ExePath, $ExpectedSizes, $CheckRenderSizes, $RequireNordLightTile)
}

function Refresh-WindowsShellIconCache {
  param(
    [string]$ExePath = "",
    [string]$InstallDir = "",
    [switch]$IncludePinnedShortcuts
  )
  try {
    Initialize-AnnaWinIconTools
    $matchedShortcuts = New-Object System.Collections.Generic.List[string]
    if ($IncludePinnedShortcuts -and (-not [string]::IsNullOrWhiteSpace($ExePath))) {
      $normExe = [System.IO.Path]::GetFullPath($ExePath)
      $shortcutDirs = @(
        (Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),
        (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"),
        (Join-Path $env:USERPROFILE "Desktop")
      )
      $wsh = $null
      try {
        $wsh = New-Object -ComObject WScript.Shell
        foreach ($dir in $shortcutDirs) {
          if ([string]::IsNullOrWhiteSpace($dir) -or (-not (Test-Path -LiteralPath $dir))) { continue }
          $lnks = Get-ChildItem -LiteralPath $dir -Recurse -Filter "*.lnk" -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like "*ANNA*" }
          foreach ($lnkFile in $lnks) {
            try {
              $sc = $wsh.CreateShortcut($lnkFile.FullName)
              if ($sc -and $sc.TargetPath) {
                $targetFull = [System.IO.Path]::GetFullPath($sc.TargetPath)
                if ($targetFull.Equals($normExe, [System.StringComparison]::OrdinalIgnoreCase)) {
                  $matchedShortcuts.Add($lnkFile.FullName)
                }
              }
            } catch {}
          }
        }
      } catch {} finally {
        if ($null -ne $wsh) {
          try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($wsh) } catch {}
        }
      }
    }

    [AnnaPeIconTools]::NotifyShellIconUpdated($ExePath, $InstallDir, $matchedShortcuts.ToArray())

    # Trigger Windows 10/11 built-in silent icon cache refresh (headless, zero GUI window)
    $ie4uinit = Join-Path $env:SystemRoot "System32\ie4uinit.exe"
    if (Test-Path -LiteralPath $ie4uinit -PathType Leaf) {
      $psi = New-Object System.Diagnostics.ProcessStartInfo($ie4uinit, "-show")
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
      $proc = [System.Diagnostics.Process]::Start($psi)
      if ($null -ne $proc) {
        [void]$proc.WaitForExit(4000)
        $proc.Dispose()
      }
    }
  } catch {
    # Non-fatal: Shell notification failure must never abort install or rollback
  }
}
