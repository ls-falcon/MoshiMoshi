import { TextInput as RNTextInput } from 'react-native';
import type { TextInputProps } from 'react-native';

/**
 * TextInput with the DM Sans family from DESIGN.md.
 *
 * Import `TextInput` from here instead of `react-native` in screens.
 */
type Props = TextInputProps & { className?: string };

export function TextInput({ style, ...rest }: Props) {
  return <RNTextInput {...rest} style={[{ fontFamily: 'DMSans_400Regular' }, style]} />;
}
