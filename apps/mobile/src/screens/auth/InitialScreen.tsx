import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export interface InitialScreenProps {
  onGoToLogin: () => void;
  onGoToRegister: () => void;
}

/**
 * Landing screen of the auth flow (prototype "LoginOrRegister").
 *
 * The prototype's styling lives in `figmaPrototipes`; this is the React Native
 * translation of it using the same Tailwind design tokens. The brand mark uses a
 * solid brand fill because NativeWind v4 has no gradient utility.
 */
export function InitialScreen({ onGoToLogin, onGoToRegister }: InitialScreenProps) {
  const insets = useSafeAreaInsets();

  return (
    <View
      className="flex-1 overflow-hidden bg-[#fbfaff]"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <View className="absolute -right-[110px] -top-[90px] h-[280px] w-[280px] rounded-full bg-[#6c5ce71a]" />
      <View className="absolute -left-[130px] bottom-[120px] h-[240px] w-[240px] rounded-full bg-[#49beab17]" />

      <View className="z-10 flex-1 justify-between px-7 pb-9 pt-16">
        <View className="flex-1 justify-center">
          <View className="h-20 w-20 items-center justify-center rounded-[26px] bg-brand">
            <Text className="text-4xl text-white">📞</Text>
          </View>
          <Text className="mt-8 text-sm font-semibold tracking-[0.16em] text-brand">
            MOSHIMOSHI
          </Text>
          <Text className="mt-3 max-w-[320px] text-[42px] font-semibold leading-[1.04] tracking-[-0.045em] text-[#171525]">
            Llamadas que se sienten un poco más tranquilas.
          </Text>
          <Text className="mt-5 max-w-[310px] text-base leading-7 text-[#696678]">
            Filtra tus llamadas, define tus preferencias y decide quién puede comunicarse
            contigo.
          </Text>
        </View>

        <View>
          <Pressable
            testID="initial-login-button"
            accessibilityRole="button"
            onPress={onGoToLogin}
            className="h-[54px] w-full items-center justify-center rounded-[17px] bg-brand active:scale-[0.985]"
          >
            <Text className="text-[15px] font-semibold text-white">Iniciar sesión</Text>
          </Pressable>
          <Pressable
            testID="initial-register-button"
            accessibilityRole="button"
            onPress={onGoToRegister}
            className="mt-3 h-[54px] w-full items-center justify-center rounded-[17px] border border-[#dedbe7] bg-[#ffffffb3] active:scale-[0.985]"
          >
            <Text className="text-[15px] font-semibold text-[#373242]">Registrarse</Text>
          </Pressable>
          <Text className="pt-3 text-center text-xs leading-5 text-[#8b8798]">
            Al continuar, aceptas los{' '}
            <Text className="font-medium text-[#565263]">
              Términos y la Política de privacidad
            </Text>{' '}
            de MoshiMoshi.
          </Text>
        </View>
      </View>
    </View>
  );
}
