import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export interface UserStatusScreenProps {
  onBack?: () => void;
}

/**
 * Configuration > user status (profile status / silence filter). The prototype
 * leaves this screen as a placeholder ("TBD"), so the content is intentionally
 * empty until the spec defines the controls. Only the chrome is implemented.
 */
export function UserStatusScreen({ onBack }: UserStatusScreenProps) {
  const insets = useSafeAreaInsets();

  return (
    <View
      className="flex-1 bg-[#f8f7fb]"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <View className="px-5 pt-5">
        {onBack ? (
          <Pressable
            testID="user-status-back-button"
            accessibilityRole="button"
            onPress={onBack}
            className="-ml-2 mb-3 h-10 w-10 items-center justify-center rounded-2xl active:bg-[#efedf4]"
          >
            <Text className="text-xl text-[#373242]">←</Text>
          </Pressable>
        ) : null}
        <Text className="text-[11px] font-semibold tracking-[0.15em] text-[#777286]">
          CONFIGURACIÓN
        </Text>
        <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-[#171525]">
          Estado del usuario
        </Text>
      </View>

      <View className="flex-1 items-center justify-center px-5">
        <View className="mt-8 w-full items-center rounded-[28px] border border-dashed border-[#dcd8e5] bg-white/60 px-6 py-12">
          <Text className="text-lg font-semibold text-[#26232f]">TBD</Text>
        </View>
      </View>
    </View>
  );
}
