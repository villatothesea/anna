import { mount, signal, Text, View } from "nsh";
import { getThemePalette } from "../theme/nord";
import type { ImageLightboxItem } from "../client/types";
import { stepLightboxIndex } from "../client/lightboxGallery";
import { ImageLightbox } from "./ImageLightbox";

const GALLERY_ITEMS: ImageLightboxItem[] = [
  { src: "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='120'%3E%3Crect width='200' height='120' fill='%235E81AC'/%3E%3C/svg%3E", name: "shot-1.svg" },
  { src: "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='120'%3E%3Crect width='200' height='120' fill='%23A3BE8C'/%3E%3C/svg%3E", name: "shot-2.svg" },
  { src: "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='120'%3E%3Crect width='200' height='120' fill='%23D08770'/%3E%3C/svg%3E", name: "shot-3.svg" },
];

function GalleryLightboxFixture() {
  const palette = () => getThemePalette("dark", "stone", "cobalt-blue", 6);
  const image = signal<ImageLightboxItem | null>(null);
  const gallery = signal<ImageLightboxItem[]>([]);
  const index = signal(-1);

  return (
    <View style={{ width: 960, height: 640, padding: 16, gap: 8 }}>
      <View
        role="button"
        testID="open-single"
        style={{ width: 120, height: 32 }}
        onPress={() => {
          gallery.set([]);
          index.set(-1);
          image.set(GALLERY_ITEMS[0]!);
        }}
      >
        <Text>OpenSingle</Text>
      </View>
      <View
        role="button"
        testID="open-gallery"
        style={{ width: 120, height: 32 }}
        onPress={() => {
          gallery.set(GALLERY_ITEMS);
          index.set(1);
          image.set(GALLERY_ITEMS[1]!);
        }}
      >
        <Text>OpenGallery</Text>
      </View>
      <ImageLightbox
        image={image}
        gallery={gallery}
        index={index}
        palette={palette}
        locale={() => "zh"}
        onNavigate={(delta) => {
          const list = gallery();
          const next = stepLightboxIndex(index(), list.length, delta);
          if (next >= 0 && next < list.length) {
            index.set(next);
            image.set(list[next]!);
          }
        }}
        onClose={() => {
          image.set(null);
          gallery.set([]);
          index.set(-1);
        }}
      />
    </View>
  );
}

mount(() => <GalleryLightboxFixture />);
