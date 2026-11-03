import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Ban,
  ChevronRight,
  Hourglass,
  ListChecks,
  Mic,
  Moon,
  type LucideIcon,
} from 'lucide-react-native';

import { Text } from '../../components/AppText';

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
  icon: LucideIcon;
}

export const configurationItems: readonly ConfigurationItem[] = [
  {
    route: 'blocked-prefixes',
    label: 'Prefijos bloqueados',
    description: 'Bloquea rangos de números completos',
    icon: Ban,
  },
  {
    route: 'blacklist-whitelist',
    label: 'Lista negra / lista blanca',
    description: 'Controla quién puede contactarte',
    icon: ListChecks,
  },
  {
    route: 'user-status',
    label: 'Estado del usuario',
    description: 'Define tu disponibilidad',
    icon: Moon,
  },
  {
    route: 'voicemails',
    label: 'Mensajes de voz',
    description: 'Escucha los mensajes que dejaron',
    icon: Mic,
  },
  {
    route: 'exception',
    label: 'Esperando llamada',
    description: 'Deja pasar llamadas desconocidas por un tiempo',
    icon: Hourglass,
  },
];

export interface ConfigurationScreenProps {
  onNavigate: (route: ConfigRoute) => void;
}

/** Spec 007: configuration hub. Restyled to match `figmaPrototipes` and DESIGN.md. */
export function ConfigurationScreen({ onNavigate }: ConfigurationScreenProps) {
  const insets = useSafeAreaInsets();

  return (
    <View
      className="flex-1 bg-canvas"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <View className="px-5 pt-5">
        <Text className="text-[11px] font-semibold tracking-[0.12em] text-muted">
          PREFERENCIAS
        </Text>
        <Text className="text-[25px] font-semibold leading-tight tracking-[-0.035em] text-ink">
          Configuración
        </Text>
        <Text className="mt-2 text-sm leading-6 text-secondary">
          Elige cómo gestiona MoshiMoshi las llamadas entrantes.
        </Text>
      </View>

      <View className="px-5 pt-4">
        <View className="overflow-hidden rounded-card border border-line bg-card">
          {configurationItems.map((item, index) => {
            const Icon = item.icon;
            return (
              <Pressable
                key={item.route}
                testID={`configuration-${item.route}`}
                accessibilityRole="button"
                onPress={() => onNavigate(item.route)}
                className={`min-h-[82px] flex-row items-center gap-3 px-4 py-3 active:bg-surface ${
                  index > 0 ? 'border-t border-line' : ''
                }`}
              >
                <View className="h-11 w-11 items-center justify-center rounded-icon bg-brand-soft">
                  <Icon size={22} color="#5b49d1" strokeWidth={1.75} />
                </View>
                <View className="flex-1">
                  <Text className="text-[15px] font-semibold text-ink">{item.label}</Text>
                  <Text className="mt-0.5 text-xs text-muted">{item.description}</Text>
                </View>
                <ChevronRight size={18} color="#6b667a" strokeWidth={1.75} />
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}
