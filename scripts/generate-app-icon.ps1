<#
.SYNOPSIS
  Generates high-DPI crisp Windows application icons for ANNA (Prod & DEV).

.DESCRIPTION
  Renders ANNA's official Nord Light 2x2 bilateral mirror wordmark (ΛN / ИΛ, #2E3440 Polar Night
  on #ECEFF4 Snow Storm rounded light tile with 6px/32px (18.75%) anti-aliased corner radius,
  matching assets/anna-logo-light.svg so Task Manager, Explorer, and Taskbar icons stay crisp
  and legible on both dark and light Windows surfaces) using:
    1. Complete 14-frame multi-DPI matrix: 16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64, 128, 256
    2. Optical margin tightening + integer physical pixel-grid stem snapping for <= 64px
    3. 8x supersampling (4x for >= 256px) + C# LockBits premultiplied-alpha exact box integration
       with subtle diagonal edge micro-sharpening (eliminates GDI+ -0.5px shift & dark haloing)
    4. Distinct high-contrast #F5C518 / #111111 DEV corner badge for anna-dev-icon.{ico,png}

  Outputs:
    - assets/anna-icon.png (512x512)
    - apps/desktop/src/assets/anna-icon.png (512x512)
    - assets/anna-icon.ico (14 PNG frames)
    - assets/anna-dev-icon.png (512x512 with yellow DEV badge)
    - assets/anna-dev-icon.ico (14 PNG frames with yellow DEV badge)
    - apps/desktop/src/assets/tray/tray-idle.png + tray-running.png (2 Prod 32x32 static PNGs)
    - apps/desktop/src/assets/tray/tray-dev-idle.png + tray-dev-running.png (2 DEV 32x32 static PNGs)
#>
[CmdletBinding()]
param(
  [string]$RepoRoot = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
  $RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
} else {
  $RepoRoot = (Resolve-Path $RepoRoot).Path
}

Add-Type -AssemblyName System.Drawing

$CrispRasterizerCs = @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class AnnaIconRasterizer {
  private static double Clamp01(double v) {
    if (v < 0.0) return 0.0;
    if (v > 1.0) return 1.0;
    return v;
  }

  private static byte ClampByte(double v) {
    int i = (int)Math.Round(v);
    if (i < 0) return 0;
    if (i > 255) return 255;
    return (byte)i;
  }

  private const double CornerRadiusRatio = 6.0 / 32.0; // Visual 6px radius at 32x32 (24px on 128x128)
  // Apple HIG macOS app icon template: 824x824 rounded icon centered inside 1024x1024 canvas
  // (~9.77% / ~10% transparent safe outer margin on every side so Dock icons match system apps).
  private const double MacOsTileScaleRatio = 824.0 / 1024.0;
  private const double MacOsCornerRadiusRatio = 185.0 / 824.0;

  private static GraphicsPath CreateRoundedRectPath(float x, float y, float w, float h, float radius) {
    GraphicsPath path = new GraphicsPath();
    float d = radius * 2.0f;
    if (d <= 0.0f) {
      path.AddRectangle(new RectangleF(x, y, w, h));
      return path;
    }
    if (d > w) d = w;
    if (d > h) d = h;
    path.AddArc(x, y, d, d, 180.0f, 90.0f);
    path.AddArc(x + w - d, y, d, d, 270.0f, 90.0f);
    path.AddArc(x + w - d, y + h - d, d, d, 0.0f, 90.0f);
    path.AddArc(x, y + h - d, d, d, 90.0f, 90.0f);
    path.CloseFigure();
    return path;
  }

  private static void GetGridMetrics(int size, out int padPx, out int gapPx, out int cellPx, out int stemPx) {
    // Optical ~10-12.5% padding keeps all 4 glyphs centered with clean clearance inside the 18.75% rounded corners.
    switch (size) {
      case 16: padPx = 2; gapPx = 2; cellPx = 5; stemPx = 2; return;
      case 20: padPx = 2; gapPx = 2; cellPx = 7; stemPx = 2; return;
      case 24: padPx = 2; gapPx = 2; cellPx = 9; stemPx = 3; return;
      case 28: padPx = 3; gapPx = 2; cellPx = 10; stemPx = 3; return;
      case 30: padPx = 3; gapPx = 2; cellPx = 11; stemPx = 3; return;
      case 32: padPx = 3; gapPx = 2; cellPx = 12; stemPx = 3; return;
      case 36: padPx = 4; gapPx = 2; cellPx = 13; stemPx = 4; return;
      case 40: padPx = 4; gapPx = 4; cellPx = 14; stemPx = 4; return;
      case 42: padPx = 4; gapPx = 4; cellPx = 15; stemPx = 4; return;
      case 48: padPx = 5; gapPx = 4; cellPx = 17; stemPx = 5; return;
      default: {
        padPx = (int)Math.Round(size * (14.0 / 128.0));
        int rawGap = (int)Math.Round(size * (12.0 / 128.0));
        gapPx = ((size - 2 * padPx - rawGap) % 2 == 0) ? rawGap : rawGap + 1;
        cellPx = (size - 2 * padPx - gapPx) / 2;
        stemPx = Math.Max(2, (int)Math.Round(cellPx * (12.8 / 44.0)));
        return;
      }
    }
  }

  private static PointF[][] BuildPolygons(int size, int factor) {
    if (size <= 64) {
      int padPx, gapPx, cellPx, stemPx;
      GetGridMetrics(size, out padPx, out gapPx, out cellPx, out stemPx);

      float xL0 = padPx * factor;
      float xL1 = (padPx + cellPx) * factor;
      float xR0 = (padPx + cellPx + gapPx) * factor;
      float xR1 = (padPx + 2 * cellPx + gapPx) * factor;

      float yT0 = padPx * factor;
      float yT1 = (padPx + cellPx) * factor;
      float yB0 = (padPx + cellPx + gapPx) * factor;
      float yB1 = (padPx + 2 * cellPx + gapPx) * factor;

      float stem = stemPx * factor;
      float cell = cellPx * factor;
      float apexHalf = (float)Math.Round(cellPx * (6.2 / 44.0)) * factor;
      if (apexHalf < factor) apexHalf = factor;
      float legFoot = (float)Math.Max(stem, Math.Round(cellPx * (13.2 / 44.0)) * factor);
      float innerPeakYOffset = (float)Math.Round(cellPx * (19.5 / 44.0)) * factor;

      // Top-left Λ (snapped baseline yT0/yT1, apex & feet aligned to integer pixels)
      float tlMid = (xL0 + xL1) * 0.5f;
      PointF[] tlLambda = new PointF[] {
        new PointF(xL0, yT1),
        new PointF(tlMid - apexHalf, yT0),
        new PointF(tlMid + apexHalf, yT0),
        new PointF(xL1, yT1),
        new PointF(xL1 - legFoot, yT1),
        new PointF(tlMid, yT0 + innerPeakYOffset),
        new PointF(xL0 + legFoot, yT1),
      };

      // Top-right N (exact integer physical vertical stems: [xR0, xR0+stem] and [xR1-stem, xR1])
      float diagTopY = yT0 + cell * (26.5f / 44.0f);
      float diagBotY = yT0 + cell * (17.5f / 44.0f);
      PointF[] trN = new PointF[] {
        new PointF(xR0, yT0),
        new PointF(xR0 + stem, yT0),
        new PointF(xR1 - stem, diagTopY),
        new PointF(xR1 - stem, yT0),
        new PointF(xR1, yT0),
        new PointF(xR1, yT1),
        new PointF(xR1 - stem, yT1),
        new PointF(xR0 + stem, diagBotY),
        new PointF(xR0 + stem, yT1),
        new PointF(xR0, yT1),
      };

      // Bottom-left И (exact mirror of N with integer physical vertical stems)
      float blDiagTopY = yB0 + cell * (26.5f / 44.0f);
      float blDiagBotY = yB0 + cell * (17.5f / 44.0f);
      PointF[] blRevN = new PointF[] {
        new PointF(xL1, yB0),
        new PointF(xL1 - stem, yB0),
        new PointF(xL0 + stem, blDiagTopY),
        new PointF(xL0 + stem, yB0),
        new PointF(xL0, yB0),
        new PointF(xL0, yB1),
        new PointF(xL0 + stem, yB1),
        new PointF(xL1 - stem, blDiagBotY),
        new PointF(xL1 - stem, yB1),
        new PointF(xL1, yB1),
      };

      // Bottom-right Λ
      float brMid = (xR0 + xR1) * 0.5f;
      PointF[] brLambda = new PointF[] {
        new PointF(xR0, yB1),
        new PointF(brMid - apexHalf, yB0),
        new PointF(brMid + apexHalf, yB0),
        new PointF(xR1, yB1),
        new PointF(xR1 - legFoot, yB1),
        new PointF(brMid, yB0 + innerPeakYOffset),
        new PointF(xR0 + legFoot, yB1),
      };

      return new PointF[][] { tlLambda, trN, blRevN, brLambda };
    }

    // >= 128px: exact original M1 Heavy 128x128 geometry
    float s = (size * factor) / 128.0f;
    return new PointF[][] {
      new PointF[] {
        new PointF(14.0f*s, 58.0f*s), new PointF(29.8f*s, 14.0f*s), new PointF(42.2f*s, 14.0f*s),
        new PointF(58.0f*s, 58.0f*s), new PointF(44.8f*s, 58.0f*s), new PointF(36.0f*s, 33.5f*s),
        new PointF(27.2f*s, 58.0f*s),
      },
      new PointF[] {
        new PointF(70.0f*s, 14.0f*s), new PointF(82.8f*s, 14.0f*s), new PointF(101.6f*s, 40.5f*s),
        new PointF(101.6f*s, 14.0f*s), new PointF(114.0f*s, 14.0f*s), new PointF(114.0f*s, 58.0f*s),
        new PointF(101.2f*s, 58.0f*s), new PointF(82.4f*s, 31.5f*s), new PointF(82.4f*s, 58.0f*s),
        new PointF(70.0f*s, 58.0f*s),
      },
      new PointF[] {
        new PointF(58.0f*s, 70.0f*s), new PointF(45.2f*s, 70.0f*s), new PointF(26.4f*s, 96.5f*s),
        new PointF(26.4f*s, 70.0f*s), new PointF(14.0f*s, 70.0f*s), new PointF(14.0f*s, 114.0f*s),
        new PointF(26.8f*s, 114.0f*s), new PointF(45.6f*s, 87.5f*s), new PointF(45.6f*s, 114.0f*s),
        new PointF(58.0f*s, 114.0f*s),
      },
      new PointF[] {
        new PointF(70.0f*s, 114.0f*s), new PointF(85.8f*s, 70.0f*s), new PointF(98.2f*s, 70.0f*s),
        new PointF(114.0f*s, 114.0f*s), new PointF(100.8f*s, 114.0f*s), new PointF(92.0f*s, 89.5f*s),
        new PointF(83.2f*s, 114.0f*s),
      },
    };
  }

  private static void DrawDevBadge(Graphics g, int size, int factor) {
    // Pixel-snapped high-contrast yellow (#F5C518) + #111111 border corner badge in bottom-right
    int badgePx = Math.Max(7, (int)Math.Round(size * 0.44));
    if (size >= 32) {
      badgePx = Math.Max(14, (int)Math.Round(size * 0.44));
    }
    int marginPx = (size <= 24) ? 0 : Math.Max(1, (int)Math.Round(size * 0.03));
    int bx = (size - badgePx - marginPx) * factor;
    int by = (size - badgePx - marginPx) * factor;
    int bw = badgePx * factor;
    int bh = badgePx * factor;
    int border = Math.Max(1, (int)Math.Round(size >= 128 ? size * 0.025 : 1.0)) * factor;

    using (SolidBrush borderBrush = new SolidBrush(Color.FromArgb(255, 0x11, 0x11, 0x11)))
    using (SolidBrush yellowBrush = new SolidBrush(Color.FromArgb(255, 0xF5, 0xC5, 0x18))) {
      g.FillRectangle(borderBrush, bx, by, bw, bh);
      g.FillRectangle(yellowBrush, bx + border, by + border, bw - 2 * border, bh - 2 * border);

      if (size >= 32) {
        // Bold geometric 'D' letterform inside the yellow badge (pure crisp vectors, font-independent)
        int pad = Math.Max(2, (int)Math.Round(badgePx * 0.20)) * factor;
        int lx = bx + border + pad;
        int ly = by + border + pad;
        int lw = bw - 2 * (border + pad);
        int lh = bh - 2 * (border + pad);
        int stroke = Math.Max(2, (int)Math.Round(badgePx * 0.16)) * factor;

        if (lw > stroke * 2 && lh > stroke * 2) {
          int cut = Math.Max(stroke, lw / 3);
          PointF[] outerD = new PointF[] {
            new PointF(lx, ly),
            new PointF(lx + lw - cut, ly),
            new PointF(lx + lw, ly + cut),
            new PointF(lx + lw, ly + lh - cut),
            new PointF(lx + lw - cut, ly + lh),
            new PointF(lx, ly + lh),
          };
          g.FillPolygon(borderBrush, outerD);

          int ix = lx + stroke;
          int iy = ly + stroke;
          int iw = lw - 2 * stroke;
          int ih = lh - 2 * stroke;
          int icut = Math.Max(1, cut - stroke / 2);
          if (iw > 0 && ih > 0) {
            PointF[] innerD = new PointF[] {
              new PointF(ix, iy),
              new PointF(ix + Math.Max(0, iw - icut), iy),
              new PointF(ix + iw, iy + Math.Min(icut, ih / 2)),
              new PointF(ix + iw, iy + Math.Max(ih / 2, ih - icut)),
              new PointF(ix + Math.Max(0, iw - icut), iy + ih),
              new PointF(ix, iy + ih),
            };
            g.FillPolygon(yellowBrush, innerD);
          }
        }
      }
    }
  }

  private static void DrawRunningDotBadge(Graphics g, int size, int factor) {
    // Top-right crisp emerald running status dot (#22C55E) with pure white (#FFFFFF) anti-blend ring.
    // Positioned at top-right to avoid the bottom-right DEV yellow badge, and integer-aligned at
    // both 32px (14px outer / 10px core / 2px ring) and 16px (7px / 5px / 1px) Windows tray DPIs.
    float outerPx = (size == 32) ? 14.0f : Math.Max(7.0f, (float)Math.Round(size * (14.0 / 32.0)));
    float ringPx = (size == 32) ? 2.0f : Math.Max(1.0f, (float)Math.Round(size * (2.0 / 32.0)));
    float outer = outerPx * factor;
    float ring = ringPx * factor;
    float x = size * factor - outer;
    float y = 0.0f;

    using (SolidBrush ringBrush = new SolidBrush(Color.FromArgb(255, 0xFF, 0xFF, 0xFF)))
    using (SolidBrush dotBrush = new SolidBrush(Color.FromArgb(255, 0x22, 0xC5, 0x5E))) {
      g.FillEllipse(ringBrush, x, y, outer, outer);
      g.FillEllipse(dotBrush, x + ring, y + ring, outer - 2.0f * ring, outer - 2.0f * ring);
    }
  }

  private static byte[] DownsampleAndEncodePng(Bitmap hiBmp, int size, int factor) {
    int hiSize = size * factor;
    using (Bitmap outBmp = new Bitmap(size, size, PixelFormat.Format32bppArgb)) {
      Rectangle hiRect = new Rectangle(0, 0, hiSize, hiSize);
      Rectangle outRect = new Rectangle(0, 0, size, size);
      BitmapData hiData = hiBmp.LockBits(hiRect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      BitmapData outData = outBmp.LockBits(outRect, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      try {
        int hiStride = hiData.Stride;
        int outStride = outData.Stride;
        byte[] hiBuf = new byte[hiStride * hiSize];
        byte[] outBuf = new byte[outStride * size];
        Marshal.Copy(hiData.Scan0, hiBuf, 0, hiBuf.Length);

        double invSamples = 1.0 / (factor * factor);

        for (int y = 0; y < size; y++) {
          int outRow = y * outStride;
          for (int x = 0; x < size; x++) {
            double sumA = 0.0;
            double sumR = 0.0;
            double sumG = 0.0;
            double sumB = 0.0;

            int y0 = y * factor;
            int x0 = x * factor;
            for (int sy = 0; sy < factor; sy++) {
              int rowOff = (y0 + sy) * hiStride + x0 * 4;
              for (int sx = 0; sx < factor; sx++) {
                int p = rowOff + sx * 4;
                double a = hiBuf[p + 3] / 255.0;
                if (a > 0.0) {
                  sumA += a;
                  sumB += hiBuf[p] * a;
                  sumG += hiBuf[p + 1] * a;
                  sumR += hiBuf[p + 2] * a;
                }
              }
            }

            int dst = outRow + x * 4;
            if (sumA <= 0.0) {
              outBuf[dst] = 0;
              outBuf[dst + 1] = 0;
              outBuf[dst + 2] = 0;
              outBuf[dst + 3] = 0;
            } else {
              double cov = Clamp01(sumA * invSamples);
              outBuf[dst] = ClampByte(sumB / sumA);
              outBuf[dst + 1] = ClampByte(sumG / sumA);
              outBuf[dst + 2] = ClampByte(sumR / sumA);
              outBuf[dst + 3] = ClampByte(cov * 255.0);
            }
          }
        }

        Marshal.Copy(outBuf, 0, outData.Scan0, outBuf.Length);
      } finally {
        hiBmp.UnlockBits(hiData);
        outBmp.UnlockBits(outData);
      }

      using (MemoryStream ms = new MemoryStream()) {
        outBmp.Save(ms, ImageFormat.Png);
        return ms.ToArray();
      }
    }
  }

  public static byte[] RenderPngBytes(int size, bool devBadge) {
    return RenderPngBytes(size, devBadge, false);
  }

  public static byte[] RenderPngBytes(int size, bool devBadge, bool runningDot) {
    int factor = (size <= 128) ? 8 : 4;
    int hiSize = size * factor;

    using (Bitmap hiBmp = new Bitmap(hiSize, hiSize, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(hiBmp)) {
        // Transparent exterior + anti-aliased Nord Light Snow Storm (#ECEFF4) rounded square tile
        // (6px/32px visual radius ratio) so ANNA.exe stays crisp & legible in both dark & light
        // Windows Task Manager, Explorer, Alt+Tab, and Taskbar.
        g.Clear(Color.Transparent);
        g.SmoothingMode = SmoothingMode.HighQuality;
        g.PixelOffsetMode = PixelOffsetMode.Half;
        g.CompositingQuality = CompositingQuality.HighQuality;

        float radius = (float)(hiSize * CornerRadiusRatio);
        using (GraphicsPath tilePath = CreateRoundedRectPath(0.0f, 0.0f, hiSize, hiSize, radius)) {
          using (SolidBrush bg = new SolidBrush(Color.FromArgb(255, 0xEC, 0xEF, 0xF4))) {
            g.FillPath(bg, tilePath);
          }

          using (SolidBrush fg = new SolidBrush(Color.FromArgb(255, 0x2E, 0x34, 0x40))) {
            PointF[][] polys = BuildPolygons(size, factor);
            for (int i = 0; i < polys.Length; i++) {
              g.FillPolygon(fg, polys[i]);
            }
          }

          if (devBadge) {
            g.SetClip(tilePath);
            DrawDevBadge(g, size, factor);
            g.ResetClip();
          }

          if (runningDot) {
            DrawRunningDotBadge(g, size, factor);
          }
        }
      }

      return DownsampleAndEncodePng(hiBmp, size, factor);
    }
  }

  public static byte[] RenderMacOsPngBytes(int size, bool devBadge) {
    int factor = (size >= 1024) ? 2 : (size <= 128 ? 8 : 4);
    int hiSize = size * factor;
    float tileSize = (float)(hiSize * MacOsTileScaleRatio);
    float margin = (hiSize - tileSize) * 0.5f;
    float tileRadius = (float)(tileSize * MacOsCornerRadiusRatio);

    using (Bitmap hiBmp = new Bitmap(hiSize, hiSize, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(hiBmp)) {
        g.Clear(Color.Transparent);
        g.SmoothingMode = SmoothingMode.HighQuality;
        g.PixelOffsetMode = PixelOffsetMode.Half;
        g.CompositingQuality = CompositingQuality.HighQuality;

        using (GraphicsPath tilePath = CreateRoundedRectPath(margin, margin, tileSize, tileSize, tileRadius)) {
          using (SolidBrush bg = new SolidBrush(Color.FromArgb(255, 0xEC, 0xEF, 0xF4))) {
            g.FillPath(bg, tilePath);
          }

          GraphicsState saved = g.Save();
          g.SetClip(tilePath);
          g.TranslateTransform(margin, margin);
          float scale = tileSize / hiSize;
          g.ScaleTransform(scale, scale);

          using (SolidBrush fg = new SolidBrush(Color.FromArgb(255, 0x2E, 0x34, 0x40))) {
            PointF[][] polys = BuildPolygons(size, factor);
            for (int i = 0; i < polys.Length; i++) {
              g.FillPolygon(fg, polys[i]);
            }
          }

          if (devBadge) {
            DrawDevBadge(g, size, factor);
          }

          g.Restore(saved);
        }
      }

      return DownsampleAndEncodePng(hiBmp, size, factor);
    }
  }
}
'@

if (-not ("AnnaIconRasterizer" -as [type])) {
  Add-Type -TypeDefinition $CrispRasterizerCs -Language CSharp -ReferencedAssemblies @("System.Drawing.dll")
}

function New-Anna2x2PngBytes([int]$Size, [switch]$DevBadge) {
  return [AnnaIconRasterizer]::RenderPngBytes($Size, [bool]$DevBadge.IsPresent)
}

function New-Anna2x2MacOsPngBytes([int]$Size, [switch]$DevBadge) {
  return [AnnaIconRasterizer]::RenderMacOsPngBytes($Size, [bool]$DevBadge.IsPresent)
}

function Write-BigEndianUInt32([System.IO.BinaryWriter]$Writer, [UInt32]$Value) {
  $bytes = [BitConverter]::GetBytes($Value)
  if ([BitConverter]::IsLittleEndian) {
    [Array]::Reverse($bytes)
  }
  $Writer.Write($bytes)
}

function Write-MacOsIcns([string]$Path, [switch]$DevBadge) {
  # Apple ICNS multi-resolution PNG chunks (modern macOS 10.7+ format) with HIG ~10% transparent safe margin.
  $icnsSpecs = @(
    @{ Type = "icp4"; Size = 16 },
    @{ Type = "icp5"; Size = 32 },
    @{ Type = "ic11"; Size = 32 },
    @{ Type = "icp6"; Size = 64 },
    @{ Type = "ic12"; Size = 64 },
    @{ Type = "ic07"; Size = 128 },
    @{ Type = "ic08"; Size = 256 },
    @{ Type = "ic13"; Size = 256 },
    @{ Type = "ic09"; Size = 512 },
    @{ Type = "ic14"; Size = 512 },
    @{ Type = "ic10"; Size = 1024 }
  )

  $pngCache = @{}
  $chunks = @()
  [UInt32]$totalLen = 8
  foreach ($spec in $icnsSpecs) {
    $sz = [int]$spec.Size
    if (-not $pngCache.ContainsKey($sz)) {
      $pngCache[$sz] = New-Anna2x2MacOsPngBytes -Size $sz -DevBadge:$DevBadge
    }
    $pngBytes = [byte[]]$pngCache[$sz]
    $chunks += ,@([string]$spec.Type, $pngBytes)
    $totalLen += [UInt32](8 + $pngBytes.Length)
  }

  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  try {
    $bw.Write([System.Text.Encoding]::ASCII.GetBytes("icns"))
    Write-BigEndianUInt32 $bw $totalLen
    foreach ($chunk in $chunks) {
      $typeStr = [string]$chunk[0]
      $data = [byte[]]$chunk[1]
      $bw.Write([System.Text.Encoding]::ASCII.GetBytes($typeStr))
      Write-BigEndianUInt32 $bw ([UInt32](8 + $data.Length))
      $bw.Write($data)
    }
    [System.IO.File]::WriteAllBytes($Path, $ms.ToArray())
  } finally {
    $bw.Dispose()
    $ms.Dispose()
  }
}

function Write-MultiFrameIco([string]$Path, [int[]]$Sizes, [switch]$DevBadge) {
  $frames = @()
  foreach ($sz in $Sizes) {
    $frames += ,@($sz, (New-Anna2x2PngBytes -Size $sz -DevBadge:$DevBadge))
  }

  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  try {
    # ICONDIR header: reserved=0, type=1 (ICO), count=N
    $bw.Write([UInt16]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]$frames.Count)

    $offset = 6 + (16 * $frames.Count)
    foreach ($frame in $frames) {
      $sz = [int]$frame[0]
      $bytes = [byte[]]$frame[1]
      $dimByte = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
      $bw.Write($dimByte)            # bWidth
      $bw.Write($dimByte)            # bHeight
      $bw.Write([byte]0)             # bColorCount
      $bw.Write([byte]0)             # bReserved
      $bw.Write([UInt16]1)           # wPlanes
      $bw.Write([UInt16]32)          # wBitCount
      $bw.Write([UInt32]$bytes.Length)
      $bw.Write([UInt32]$offset)
      $offset += $bytes.Length
    }
    foreach ($frame in $frames) {
      $bw.Write([byte[]]$frame[1])
    }
    [System.IO.File]::WriteAllBytes($Path, $ms.ToArray())
  } finally {
    $bw.Dispose()
    $ms.Dispose()
  }
}

$IcoSizes = @(16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64, 128, 256)

$assetsDir = Join-Path $RepoRoot "assets"
$desktopAssetsDir = Join-Path $RepoRoot "apps\desktop\src\assets"
New-Item -ItemType Directory -Force -Path $assetsDir, $desktopAssetsDir | Out-Null

$rootPng = Join-Path $assetsDir "anna-icon.png"
$desktopPng = Join-Path $desktopAssetsDir "anna-icon.png"
$rootIco = Join-Path $assetsDir "anna-icon.ico"
$macPng = Join-Path $assetsDir "anna-icon-macos.png"
$macIcns = Join-Path $assetsDir "anna-icon.icns"
$devPng = Join-Path $assetsDir "anna-dev-icon.png"
$devIco = Join-Path $assetsDir "anna-dev-icon.ico"
$devMacPng = Join-Path $assetsDir "anna-dev-icon-macos.png"
$devMacIcns = Join-Path $assetsDir "anna-dev-icon.icns"

$png512 = New-Anna2x2PngBytes -Size 512
[System.IO.File]::WriteAllBytes($rootPng, $png512)
[System.IO.File]::WriteAllBytes($desktopPng, $png512)
$mobilePublicDir = Join-Path $RepoRoot "apps\mobile-demo\public"
if (Test-Path -LiteralPath $mobilePublicDir -PathType Container) {
  $mobilePng = Join-Path $mobilePublicDir "anna-icon.png"
  [System.IO.File]::WriteAllBytes($mobilePng, $png512)
}
Write-MultiFrameIco -Path $rootIco -Sizes $IcoSizes

$macPng1024 = New-Anna2x2MacOsPngBytes -Size 1024
[System.IO.File]::WriteAllBytes($macPng, $macPng1024)
Write-MacOsIcns -Path $macIcns

$devPng512 = New-Anna2x2PngBytes -Size 512 -DevBadge
[System.IO.File]::WriteAllBytes($devPng, $devPng512)
Write-MultiFrameIco -Path $devIco -Sizes $IcoSizes -DevBadge

$devMacPng1024 = New-Anna2x2MacOsPngBytes -Size 1024 -DevBadge
[System.IO.File]::WriteAllBytes($devMacPng, $devMacPng1024)
Write-MacOsIcns -Path $devMacIcns -DevBadge

# Generate 8x-supersampled 32x32 RGBA PNG static tray icons (Prod idle/running + DEV idle/running = 4 PNGs)
$trayDir = Join-Path $desktopAssetsDir "tray"
New-Item -ItemType Directory -Force -Path $trayDir | Out-Null

# Clean up any legacy rotating-frame PNGs so packaging only ships the 4 static tray icons
Get-ChildItem -LiteralPath $trayDir -Filter "tray-run-*.png" -ErrorAction SilentlyContinue | Remove-Item -Force
Get-ChildItem -LiteralPath $trayDir -Filter "tray-dev-run-*.png" -ErrorAction SilentlyContinue | Remove-Item -Force

$trayTotalBytes = 0
foreach ($variant in @(@{ Prefix = "tray"; Dev = $false }, @{ Prefix = "tray-dev"; Dev = $true })) {
  $idleBytes = [AnnaIconRasterizer]::RenderPngBytes(32, [bool]$variant.Dev, $false)
  $idlePath = Join-Path $trayDir ("{0}-idle.png" -f $variant.Prefix)
  [System.IO.File]::WriteAllBytes($idlePath, $idleBytes)
  $trayTotalBytes += $idleBytes.Length

  $runningBytes = [AnnaIconRasterizer]::RenderPngBytes(32, [bool]$variant.Dev, $true)
  $runningPath = Join-Path $trayDir ("{0}-running.png" -f $variant.Prefix)
  [System.IO.File]::WriteAllBytes($runningPath, $runningBytes)
  $trayTotalBytes += $runningBytes.Length
}

Write-Host "[anna-icon] Generated 14-frame crisp HD app icons (Prod + DEV) + 4 static tray PNGs ($([Math]::Round($trayTotalBytes / 1024.0, 2)) KiB):"
Write-Host "  - $rootPng ($($png512.Length) bytes, 512x512)"
Write-Host "  - $desktopPng ($($png512.Length) bytes, 512x512)"
Write-Host "  - $rootIco ($((Get-Item $rootIco).Length) bytes, 14 frames: $($IcoSizes -join '/'))"
Write-Host "  - $macPng ($($macPng1024.Length) bytes, 1024x1024, Apple HIG 824/1024 safe margin)"
Write-Host "  - $macIcns ($((Get-Item $macIcns).Length) bytes, 11 macOS ICNS chunks with HIG margin)"
Write-Host "  - $devPng ($($devPng512.Length) bytes, 512x512, DEV badge)"
Write-Host "  - $devIco ($((Get-Item $devIco).Length) bytes, 14 frames, DEV badge)"
Write-Host "  - $devMacIcns ($((Get-Item $devMacIcns).Length) bytes, macOS DEV ICNS)"
