import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type ConfigRoute =
  | 'configuration'
  | 'blocked-prefixes'
  | 'blacklist-whitelist'
  | 'user-status'
  | 'voicemails'
  | 'exception';

export interface ConfigurationItem {
  route: Exclude<ConfigRoute, 'configuration'>;
  label: string;
  description: string;
  icon: string;
}

export const configurationItems: readonly ConfigurationItem[] = [
  {
    route: 'blocked-prefixes',
    label: 'Prefijos bloqueados',
    description: 'Bloquea rangos de números completos',
    icon: '🚫',
  },
  {
    route: 'blacklist-whitelist',
    label: 'Lista negra / lista blanca',
    description: 'Controla quién puede contactarte',
    icon: '📋',
  },
  {
    route: 'user-status',
    label: 'Estado del usuario',
    description: 'Define tu disponibilidad',
    icon: '🌙',
  },
  {
    route: 'voicemails',
    label: 'Mensajes de voz',
    description: 'Escucha los mensajes que dejaron',
    icon: '🎙️',
  },
  {
    route: 'exception',
    label: 'Esperando llamada',
    description: 'Deja pasar llamadas desconocidas por un tiempo',
    icon: '⏳',
  },
];

export interface ConfigurationScreenProps {
  onNavigate: (route: ConfigRoute) => void;
}

/** Spec 007: configuration hub. Restyled to match `figmaPrototipes`. */
export function ConfigurationScreen({ onNavigate }: ConfigurationScreenProps) {
  const insets = useSafeAreaInsets();

  return (
    <View
      className="flex-1 bg-[#f8f7fb]"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <View className="px-5 pt-5">
        <Text className="text-[11px] font-semibold tracking-[0.15em] text-[#777286]">
          PREFERENCIAS
        </Text>
        <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-[#171525]">
          Configuración
        </Text>
        <Text className="mt-2 text-sm leading-6 text-[#716d7c]">
          Elige cómo gestiona MoshiMoshi las llamadas entrantes.
        </Text>
      </View>

      <View className="px-5 pt-4">
        <View className="overflow-hidden rounded-[22px] border border-[#e9e6ee] bg-white">
          {configurationItems.map((item, index) => (
            <Pressable
              key={item.route}
              testID={`configuration-${item.route}`}
              accessibilityRole="button"
              onPress={() => onNavigate(item.route)}
              className={`min-h-[82px] flex-row items-center gap-3 px-4 py-3 active:bg-[#fbfaff] ${
                index > 0 ? 'border-t border-[#eeebf1]' : ''
              }`}
            >
              <View className="h-11 w-11 items-center justify-center rounded-2xl bg-[#efedff]">
                <Text className="text-lg">{item.icon}</Text>
              </View>
              <View className="flex-1">
                <Text className="text-[15px] font-semibold text-[#24212d]">{item.label}</Text>
                <Text className="mt-0.5 text-xs text-[#817d8d]">{item.description}</Text>
              </View>
              <Text className="text-lg text-[#aaa6b3]">›</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );
}
