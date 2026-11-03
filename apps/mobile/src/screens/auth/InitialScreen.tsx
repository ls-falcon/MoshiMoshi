import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PhoneCall } from 'lucide-react-native';

import { Text } from '../../components/AppText';

export interface InitialScreenProps {
  onGoToLogin: () => void;
  onGoToRegister: () => void;
}

/**
 * Landing screen of the auth flow (prototype "LoginOrRegister").
 *
 * The violet mark, DM Sans and the paper canvas carry the identity. The two
 * decorative orbs from the prototype were removed in the 2026-11-01 design pass:
 * they added no hierarchy (DESIGN.md section 12).
 */
export function InitialScreen({ onGoToLogin, onGoToRegister }: InitialScreenProps) {
  const insets = useSafeAreaInsets();

  return (
    <View
      className="flex-1 bg-surface"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <View className="flex-1 justify-between px-7 pb-9 pt-16">
        <View className="flex-1 justify-center">
          <View className="h-20 w-20 items-center justify-center rounded-mark bg-brand">
            <PhoneCall size={32} color="#ffffff" strokeWidth={2.4} />
          </View>
          <Text className="mt-8 text-sm font-semibold tracking-[0.12em] text-brand">
            MOSHIMOSHI
          </Text>
          <Text className="mt-3 max-w-[320px] text-[42px] font-semibold leading-[1.04] tracking-[-0.045em] text-ink">
            Llamadas que se sienten un poco más tranquilas.
          </Text>
          <Text className="mt-5 max-w-[310px] text-base leading-7 text-secondary">
            Filtra tus llamadas, define tus preferencias y decide quién puede comunicarse
            contigo.
          </Text>
        </View>

        <View>
          <Pressable
            testID="initial-login-button"
            accessibilityRole="button"
            onPress={onGoToLogin}
            className="h-[54px] w-full items-center justify-center rounded-button bg-brand active:scale-[0.985]"
          >
            <Text className="text-[15px] font-semibold text-white">Iniciar sesión</Text>
          </Pressable>
          <Pressable
            testID="initial-register-button"
            accessibilityRole="button"
            onPress={onGoToRegister}
            className="mt-3 h-[54px] w-full items-center justify-center rounded-button border border-line-strong bg-card active:scale-[0.985]"
          >
            <Text className="text-[15px] font-semibold text-body">Registrarse</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
