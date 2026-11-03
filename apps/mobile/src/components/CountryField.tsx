import { useState } from 'react';
import { FlatList, Keyboard, Modal, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronDown, Globe, X } from 'lucide-react-native';

import { COUNTRY_CALLING_CODES, SUPPORTED_COUNTRY_CODES } from '@moshimoshi/shared';

import { Text } from './AppText';

/**
 * Country selector, used wherever a number needs an explicit country: the
 * registration phone field and the blocked-prefix form.
 *
 * The list is exactly `SUPPORTED_COUNTRY_CODES`, because
 * `normalizePhoneNumber` and the prefix matcher reject any other ISO code.
 * Offering a country the backend cannot normalise would only move the failure
 * to submit time.
 *
 * No flag emoji: DESIGN.md bans emoji, and flag glyphs are not rendered
 * consistently across Android vendors. The ISO code carries the same identity
 * in the badge and stays legible at 11 px.
 */

const COUNTRY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  PE: 'Perú',
  US: 'Estados Unidos',
  MX: 'México',
  CO: 'Colombia',
  AR: 'Argentina',
  CL: 'Chile',
  BR: 'Brasil',
  EC: 'Ecuador',
  BO: 'Bolivia',
  PY: 'Paraguay',
  UY: 'Uruguay',
  VE: 'Venezuela',
});

export interface CountryChoice {
  code: string;
  name: string;
  callingCode: string;
}

export const COUNTRY_CHOICES: readonly CountryChoice[] = Object.freeze(
  SUPPORTED_COUNTRY_CODES.map((code) => ({
    code,
    name: COUNTRY_NAMES[code] ?? code,
    callingCode: COUNTRY_CALLING_CODES[code],
  })).sort((left, right) => left.name.localeCompare(right.name)),
);

export function countryChoice(code: string): CountryChoice | undefined {
  return COUNTRY_CHOICES.find((choice) => choice.code === code);
}

export interface CountryFieldProps {
  value: string;
  onChange: (code: string) => void;
  testID: string;
}

export function CountryField({ value, onChange, testID }: CountryFieldProps) {
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const selected = countryChoice(value);

  const openPicker = () => {
    // A form keyboard left open would sit over the sheet.
    Keyboard.dismiss();
    setOpen(true);
  };

  const select = (code: string) => {
    onChange(code);
    setOpen(false);
  };

  return (
    <>
      <Pressable
        testID={`${testID}-trigger`}
        accessibilityRole="button"
        accessibilityLabel={
          selected
            ? `País: ${selected.name}, +${selected.callingCode}`
            : 'Selecciona un país'
        }
        accessibilityState={{ expanded: open }}
        onPress={openPicker}
        className="min-h-[56px] flex-row items-center gap-3 rounded-input border border-line-strong bg-card px-4 active:bg-surface"
      >
        {selected ? (
          <View className="h-7 w-9 items-center justify-center rounded-small bg-brand-soft">
            <Text className="text-[11px] font-semibold text-brand-deep">{selected.code}</Text>
          </View>
        ) : (
          <Globe size={20} color="#6b667a" strokeWidth={1.75} />
        )}
        <Text
          className={`flex-1 text-[15px] font-medium ${
            selected ? 'text-ink' : 'text-muted'
          }`}
          numberOfLines={1}
        >
          {selected ? selected.name : 'Selecciona un país'}
        </Text>
        {selected ? (
          <Text className="text-sm text-muted">{`+${selected.callingCode}`}</Text>
        ) : null}
        <ChevronDown size={18} color="#6b667a" strokeWidth={1.75} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
        accessibilityViewIsModal
      >
        <View className="flex-1 justify-end bg-ink/50">
          <View
            className="rounded-t-panel bg-card"
            style={{ maxHeight: '75%', paddingBottom: insets.bottom + 8 }}
          >
            <View className="flex-row items-center justify-between px-5 pb-2 pt-5">
              <Text className="text-lg font-semibold text-ink">Selecciona un país</Text>
              <Pressable
                testID={`${testID}-close`}
                accessibilityRole="button"
                accessibilityLabel="Cerrar"
                onPress={() => setOpen(false)}
                className="-mr-2 h-11 w-11 items-center justify-center rounded-icon active:bg-brand-soft"
              >
                <X size={22} color="#4a4654" strokeWidth={1.75} />
              </Pressable>
            </View>

            <FlatList
              testID={`${testID}-options`}
              data={COUNTRY_CHOICES}
              keyExtractor={(item) => item.code}
              contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 8 }}
              renderItem={({ item }) => {
                const isSelected = item.code === value;
                return (
                  <Pressable
                    testID={`${testID}-option-${item.code}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    onPress={() => select(item.code)}
                    className={`min-h-[56px] flex-row items-center gap-3 rounded-card px-3 ${
                      isSelected ? 'bg-brand-soft' : 'active:bg-surface'
                    }`}
                  >
                    <View className="h-8 w-10 items-center justify-center rounded-small bg-surface">
                      <Text className="text-[11px] font-semibold text-body">{item.code}</Text>
                    </View>
                    <Text className="flex-1 text-[15px] font-medium text-ink">{item.name}</Text>
                    <Text className="text-[13px] text-muted">{`+${item.callingCode}`}</Text>
                    {isSelected ? (
                      <Check size={18} color="#6452dd" strokeWidth={2.2} />
                    ) : null}
                  </Pressable>
                );
              }}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}
