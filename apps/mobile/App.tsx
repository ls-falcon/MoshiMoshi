import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AppNavigator } from './src/navigation/AppNavigator';
import { createCallManager } from './src/services/telephony/create-call-manager';
import './src/global.css';

export default function App() {
  return (
    <KeyboardProvider>
      <SafeAreaProvider>
        <View className="flex-1 bg-[#fbfaff]">
          <StatusBar style="dark" />
          <AppNavigator createCallManager={createCallManager} />
        </View>
      </SafeAreaProvider>
    </KeyboardProvider>
  );
}
