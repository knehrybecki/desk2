import { registerRootComponent } from 'expo';

import { Appearance } from 'react-native';
import App from './App';

// Desk is always dark. Android takes the look of its own dialogs and keyboard from the phone
// unless the app says so.
Appearance.setColorScheme('dark');

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
