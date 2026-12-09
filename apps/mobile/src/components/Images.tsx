/**
 * Images in a conversation: thumbnails that load from the Mac when shown, and a full-screen viewer
 * with pinch / double-tap zoom, drag to pan, swipe down to close and swipe sideways between images.
 */
import type { ImageRef } from '@agent-relay/protocol';
import * as Clipboard from 'expo-clipboard';
import { ChevronLeft, ChevronRight, Copy, ImageOff, Image as ImageIcon, X } from 'lucide-react-native';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture, useExclusiveGestures } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../haptics';
import { useT } from '../i18n';
import { useSessionImage } from '../relay/images';
import { radius, space, type, useTheme } from '../theme';
import { useToast } from './Toast';

interface Gallery {
  sessionId: string;
  refs: ImageRef[];
  index: number;
}

const ViewerContext = createContext<(gallery: Gallery) => void>(() => {});

export function ImageViewerProvider({ children }: { children: ReactNode }) {
  const [gallery, setGallery] = useState<Gallery | null>(null);
  return (
    <ViewerContext.Provider value={setGallery}>
      {children}
      {gallery ? <ImageViewer gallery={gallery} onClose={() => setGallery(null)} onIndex={(index) => setGallery((g) => (g ? { ...g, index } : g))} /> : null}
    </ViewerContext.Provider>
  );
}

export const useOpenImage = () => useContext(ViewerContext);

/** A thumbnail that fits `max` (keeping the aspect ratio once known); tap to open the viewer. */
export function ImageThumb({
  sessionId,
  image,
  gallery,
  index,
  max = 220,
  label,
}: {
  sessionId: string;
  /** History images say how big they are, so the placeholder already has the final size. */
  image: ImageRef & { width?: number; height?: number };
  gallery: ImageRef[];
  index: number;
  max?: number;
  label?: string;
}) {
  const t = useTheme();
  const tr = useT();
  const open = useOpenImage();
  const { image: loaded, error, retry } = useSessionImage(sessionId, image);
  const { width, height } = fitted(max, loaded ?? (image.width && image.height ? { width: image.width, height: image.height } : undefined));
  return (
    <Pressable
      onPress={() => (error ? retry() : loaded ? open({ sessionId, refs: gallery, index }) : undefined)}
      accessibilityRole="imagebutton"
      accessibilityLabel={label ?? tr('images.image')}
      style={[styles.thumb, { width, height, backgroundColor: t.raised, borderColor: t.line }]}
    >
      {loaded ? (
        <Image source={{ uri: loaded.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
      ) : error ? (
        <View style={styles.thumbState}>
          <ImageOff size={20} color={t.muted} />
          <Text style={[type.meta, { color: t.muted, textAlign: 'center' }]} numberOfLines={2}>
            {tr('images.retry')}
          </Text>
        </View>
      ) : (
        <View style={styles.thumbState}>
          <ImageIcon size={20} color={t.faint} />
          <ActivityIndicator size="small" />
        </View>
      )}
    </Pressable>
  );
}

/** Thumbnail size for an image that fits `max` (the same for a sent image and its copy in history). */
function fitted(max: number, size: { width: number; height: number } | undefined): { width: number; height: number } {
  if (!size) return { width: max, height: Math.round(max * 0.66) };
  const k = Math.min(max / size.width, max / size.height, 1.5);
  return { width: Math.max(48, Math.round(size.width * k)), height: Math.max(48, Math.round(size.height * k)) };
}

/** Images of a message being sent, from the phone itself; `progress` (0..1) while they upload. */
export function LocalImageStrip({ images, max = 200, progress }: { images: { uri: string; width: number; height: number }[]; max?: number; progress?: number }) {
  const t = useTheme();
  const size = images.length > 1 ? Math.min(max, 120) : max;
  return (
    <View style={styles.strip}>
      {images.map((image, index) => (
        <View key={`${index}:${image.uri.slice(-24)}`} style={[styles.thumb, fitted(size, image), { backgroundColor: t.raised, borderColor: t.line }]}>
          <Image source={{ uri: image.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
          {progress !== undefined && progress < 1 ? (
            <View style={[StyleSheet.absoluteFill, styles.center, styles.uploading]}>
              <Text style={[type.badge, { color: '#fff' }]}>{Math.round(progress * 100)}%</Text>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** A row of thumbnails (several images of one message). */
export function ImageStrip({ sessionId, images, max = 200 }: { sessionId: string; images: ImageRef[]; max?: number }) {
  const size = images.length > 1 ? Math.min(max, 120) : max;
  return (
    <View style={styles.strip}>
      {images.map((image, index) => (
        <ImageThumb key={'id' in image ? image.id : image.path} sessionId={sessionId} image={image} gallery={images} index={index} max={size} />
      ))}
    </View>
  );
}

const clamp = (v: number, lo: number, hi: number) => {
  'worklet';
  return Math.min(Math.max(v, lo), hi);
};

function ZoomableImage({ uri, width, height, onClose, onSwipe }: { uri: string; width: number; height: number; onClose: () => void; onSwipe: (dir: 1 | -1) => void }) {
  const screen = useWindowDimensions();
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const k = Math.min(screen.width / width, screen.height / height);
  const fitted = { width: width * k, height: height * k };

  const reset = () => {
    'worklet';
    scale.value = withTiming(1);
    savedScale.value = 1;
    x.value = withTiming(0);
    y.value = withTiming(0);
    savedX.value = 0;
    savedY.value = 0;
  };

  const pinch = usePinchGesture({
    onUpdate: (e) => {
      scale.value = clamp(savedScale.value * e.scale, 1, 5);
    },
    onDeactivate: () => {
      savedScale.value = scale.value;
      if (scale.value <= 1.01) reset();
    },
  });
  const pan = usePanGesture({
    onUpdate: (e) => {
      if (savedScale.value > 1) {
        x.value = savedX.value + e.translationX;
        y.value = savedY.value + e.translationY;
      } else {
        x.value = e.translationX;
        y.value = Math.max(0, e.translationY);
      }
    },
    onDeactivate: (e) => {
      if (savedScale.value > 1) {
        const maxX = Math.max(0, (fitted.width * savedScale.value - screen.width) / 2);
        const maxY = Math.max(0, (fitted.height * savedScale.value - screen.height) / 2);
        x.value = withTiming(clamp(x.value, -maxX, maxX));
        y.value = withTiming(clamp(y.value, -maxY, maxY));
        savedX.value = clamp(x.value, -maxX, maxX);
        savedY.value = clamp(y.value, -maxY, maxY);
        return;
      }
      if (e.translationY > 120 && e.translationY > Math.abs(e.translationX)) {
        runOnJS(onClose)();
        return;
      }
      if (Math.abs(e.translationX) > 80 && Math.abs(e.translationX) > e.translationY) runOnJS(onSwipe)(e.translationX < 0 ? 1 : -1);
      x.value = withTiming(0);
      y.value = withTiming(0);
    },
  });
  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onDeactivate: () => {
      if (savedScale.value > 1) reset();
      else {
        scale.value = withTiming(2.5);
        savedScale.value = 2.5;
      }
    },
  });
  const gesture = useExclusiveGestures(doubleTap, useSimultaneousGestures(pinch, pan));
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
    opacity: savedScale.value > 1 ? 1 : 1 - Math.min(y.value / 600, 0.5),
  }));
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.center]}>
        <Animated.Image source={{ uri }} style={[fitted, style]} resizeMode="contain" />
      </Animated.View>
    </GestureDetector>
  );
}

function ViewerPage({ sessionId, image, onClose, onSwipe }: { sessionId: string; image: ImageRef; onClose: () => void; onSwipe: (dir: 1 | -1) => void }) {
  const tr = useT();
  const { image: loaded, error, retry } = useSessionImage(sessionId, image);
  if (loaded) return <ZoomableImage key={loaded.uri.length} uri={loaded.uri} width={loaded.width} height={loaded.height} onClose={onClose} onSwipe={onSwipe} />;
  return (
    <View style={[StyleSheet.absoluteFill, styles.center]}>
      {error ? (
        <Pressable onPress={retry} style={styles.center} accessibilityRole="button">
          <ImageOff size={28} color="#bbb" />
          <Text style={[type.body, { color: '#ddd', marginTop: space.sm }]}>{tr('images.failed')}</Text>
        </Pressable>
      ) : (
        <ActivityIndicator color="#fff" />
      )}
    </View>
  );
}

function ImageViewer({ gallery, onClose, onIndex }: { gallery: Gallery; onClose: () => void; onIndex: (index: number) => void }) {
  const tr = useT();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { refs, index, sessionId } = gallery;
  const current = refs[index]!;
  const { image } = useSessionImage(sessionId, current);
  const go = useCallback(
    (dir: 1 | -1) => {
      const next = index + dir;
      if (next >= 0 && next < refs.length) {
        haptic.select();
        onIndex(next);
      }
    },
    [index, refs.length, onIndex],
  );
  const copy = async () => {
    if (!image) return;
    await Clipboard.setImageAsync(image.uri.replace(/^data:image\/\w+;base64,/, ''));
    toast(tr('images.copied'));
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <GestureHandlerRootView style={styles.viewer}>
        <ViewerPage key={index} sessionId={sessionId} image={current} onClose={onClose} onSwipe={go} />
        <View style={[styles.viewerBar, { paddingTop: insets.top + space.sm }]}>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel={tr('common.close')} style={styles.viewerButton}>
            <X size={20} color="#fff" />
          </Pressable>
          <Text style={[type.small, { color: '#fff' }]}>{refs.length > 1 ? `${index + 1} / ${refs.length}` : ''}</Text>
          <Pressable onPress={() => void copy()} hitSlop={12} accessibilityRole="button" accessibilityLabel={tr('images.copy')} style={styles.viewerButton} disabled={!image}>
            <Copy size={18} color="#fff" />
          </Pressable>
        </View>
        {refs.length > 1 ? (
          <View style={[styles.viewerNav, { bottom: insets.bottom + space.lg }]}>
            <Pressable onPress={() => go(-1)} disabled={index === 0} style={[styles.viewerButton, { opacity: index === 0 ? 0.3 : 1 }]} accessibilityLabel={tr('images.previous')}>
              <ChevronLeft size={22} color="#fff" />
            </Pressable>
            <Pressable
              onPress={() => go(1)}
              disabled={index === refs.length - 1}
              style={[styles.viewerButton, { opacity: index === refs.length - 1 ? 0.3 : 1 }]}
              accessibilityLabel={tr('images.next')}
            >
              <ChevronRight size={22} color="#fff" />
            </Pressable>
          </View>
        ) : null}
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  thumb: { borderRadius: radius.control, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderCurve: 'continuous' },
  thumbState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.xs, padding: space.sm },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  center: { alignItems: 'center', justifyContent: 'center' },
  uploading: { backgroundColor: 'rgba(0,0,0,0.4)' },
  viewer: { flex: 1, backgroundColor: '#000' },
  viewerBar: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.md },
  viewerButton: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' },
  viewerNav: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', gap: space.xl },
});
