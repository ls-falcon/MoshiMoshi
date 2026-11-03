import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_600SemiBold,
  DMSans_700Bold,
  useFonts,
} from '@expo-google-fonts/dm-sans';

import { AppNavigator } from './src/navigation/AppNavigator';
import { createCallManager } from './src/services/telephony/create-call-manager';
import './src/global.css';

export default function App() {
  // DESIGN.md: DM Sans is the brand typeface, not the platform default.
  const [fontsLoaded, fontError] = useFonts({
    DMSans_400Regular,
    DMSans_500Medium,
    DMSans_600SemiBold,
    DMSans_700Bold,
  });

  // A font error must not leave the app on a blank screen: the families fall
  // back to the platform font, which is a worse identity but a working app.
  if (!fontsLoaded && !fontError) {
    return <View className="flex-1 bg-surface" />;
  }

  return (
    <KeyboardProvider>
      <SafeAreaProvider>
        <View className="flex-1 bg-surface">
          <StatusBar style="dark" />
          <AppNavigator createCallManager={createCallManager} />
        </View>
      </SafeAreaProvider>
    </KeyboardProvider>
  );
}
