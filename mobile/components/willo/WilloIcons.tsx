import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Line, Path, RadialGradient, Stop } from 'react-native-svg';

// Icônes Lucide (ISC) redessinées en SVG, comme celles de la tab bar :
// lucide-react-native n'est pas une dépendance du projet.

type IconProps = { size: number; color: string; strokeWidth?: number };

function LucideSvg({ size, color, strokeWidth = 2, children }: IconProps & { children: React.ReactNode }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </Svg>
  );
}

export function SparklesIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
      <Path d="M20 3v4" />
      <Path d="M22 5h-4" />
      <Path d="M4 17v2" />
      <Path d="M5 18H3" />
    </LucideSvg>
  );
}

export function ArrowUpIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Path d="m5 12 7-7 7 7" />
      <Path d="M12 19V5" />
    </LucideSvg>
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Path d="m15 18-6-6 6-6" />
    </LucideSvg>
  );
}

export function CameraIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3Z" />
      <Circle cx="12" cy="13" r="3" />
    </LucideSvg>
  );
}

export function MicIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <Path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <Line x1="12" x2="12" y1="19" y2="22" />
    </LucideSvg>
  );
}

export function StopSquareIcon(props: IconProps) {
  return (
    <LucideSvg {...props} strokeWidth={props.strokeWidth ?? 2}>
      <Path d="M5 5h14v14H5z" fill={props.color} />
    </LucideSvg>
  );
}

export function PlayIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Path d="M6 4l15 8-15 8V4z" fill={props.color} />
    </LucideSvg>
  );
}

export function PauseIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Line x1="9" x2="9" y1="4" y2="20" strokeWidth={4} />
      <Line x1="15" x2="15" y1="4" y2="20" strokeWidth={4} />
    </LucideSvg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Path d="M3 6h18" />
      <Path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <Path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </LucideSvg>
  );
}

export function AlertCircleIcon(props: IconProps) {
  return (
    <LucideSvg {...props}>
      <Circle cx="12" cy="12" r="10" />
      <Line x1="12" x2="12" y1="8" y2="12" />
      <Line x1="12" x2="12.01" y1="16" y2="16" />
    </LucideSvg>
  );
}

/** Pastille or de Willo (même dégradé radial que le bouton flottant). */
export function WilloAvatar({ size }: { size: number }) {
  const r = size / 2;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0 }}>
        <Svg width={size} height={size}>
          <RadialGradient id="willoAvatarGold" cx="38%" cy="32%" r="75%" fx="38%" fy="32%">
            <Stop offset="0" stopColor="#F0D77C" />
            <Stop offset="0.55" stopColor="#D4AF37" />
            <Stop offset="1" stopColor="#9A7B2F" />
          </RadialGradient>
          <Circle cx={r} cy={r} r={r} fill="url(#willoAvatarGold)" />
        </Svg>
      </View>
      {/* View requise : sur le web, un <svg> non positionné passerait sous le dégradé */}
      <View pointerEvents="none">
        <SparklesIcon size={Math.round(size * 0.57)} color="#FFFFFF" />
      </View>
    </View>
  );
}
