// Registers the original upstream Helix Mono faces before the first native frame.
//
// Only the Medium (500) and Bold (700) faces are registered, on purpose:
// upstream Helix Mono's Regular face has 80/1000 em stems — under 1 device pixel
// at every UI size we use (0.96px at 12px, 100% DPI). Medium's 100/1000 em stems
// land on ≥1 device pixel from 10px up and match the stroke weight of Microsoft
// YaHei UI Regular (the CJK fallback, ~85–96/1000 em), so mixed Chinese/English
// lines share one even texture.
//
// With Regular absent, any `fontWeight` 100–500 resolves to the Medium face and
// 600–900 to Bold (same family, typographic name "Helix Mono"); CJK fallback
// keeps resolving 400 → YaHei UI Regular and 600/700 → YaHei UI Bold.
import "../assets/fonts/HelixMono-Medium.ttf";
import "../assets/fonts/HelixMono-Bold.ttf";
