import { Text as RNText } from 'react-native';
import type { TextProps } from 'react-native';

/**
 * Text with the DM Sans family from DESIGN.md.
 *
 * NativeWind's `font-semibold` only sets `fontWeight`, which would synthesise a
 * weight on top of the custom family. This wrapper picks the matching family and
 * removes the weight utility, so the type is the one the direction specifies.
 *
 * Import `Text` from here instead of `react-native` in screens.
 */
type Props = TextProps & { className?: string };

const WEIGHT_FAMILIES: readonly [RegExp, string][] = [
  [/\bfont-bold\b/, 'DMSans_700Bold'],
  [/\bfont-semibold\b/, 'DMSans_600SemiBold'],
  [/\bfont-medium\b/, 'DMSans_500Medium'],
];

export function Text({ className = '', style, ...rest }: Props) {
  const family =
    WEIGHT_FAMILIES.find(([pattern]) => pattern.test(className))?.[1] ?? 'DMSans_400Regular';
  const cleaned = className
    .replace(/\bfont-(bold|semibold|medium|normal|extrabold)\b/g, '')
    .trim();

  return <RNText {...rest} className={cleaned} style={[{ fontFamily: family }, style]} />;
}
