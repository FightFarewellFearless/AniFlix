import { createDrawerNavigator } from '@react-navigation/drawer';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { memo, useCallback, useEffect, useState } from 'react';
import { Platform, ToastAndroid, View } from 'react-native';
import { ActivityIndicator, Appbar, useTheme } from 'react-native-paper';
import Icon from '@react-native-vector-icons/fontawesome';
import MaterialIcons from '@react-native-vector-icons/material-icons';
import useGlobalStyles from '@assets/style';
import { RootStackNavigator, SayaDrawerNavigator } from '@/types/navigation';
import { SyncService, SyncStateSnapshot } from '@utils/sync/syncService';
import History from './Saya/History';
import WatchLater from './Saya/WatchLater';

const Drawer = createDrawerNavigator<SayaDrawerNavigator>();

function SayaSyncAction() {
  const theme = useTheme();
  const rootNav = useNavigation<NativeStackNavigationProp<RootStackNavigator>>();
  const [snap, setSnap] = useState<SyncStateSnapshot>(() => SyncService.getSnapshot());

  useEffect(() => {
    SyncService.init().catch(() => {});
    return SyncService.subscribe(setSnap);
  }, []);

  const onPress = useCallback(async () => {
    if (!snap.linked) {
      rootNav.navigate('SyncSettings');
      return;
    }
    const result = await SyncService.syncNow();
    if (Platform.OS === 'android') {
      if (result.ok) {
        ToastAndroid.show(
          result.upToDate
            ? 'Data sudah sinkron.'
            : `Sinkron selesai: ${result.historyCount ?? 0} riwayat, ${result.watchLaterCount ?? 0} tonton nanti.`,
          ToastAndroid.SHORT,
        );
      } else if (result.errorMessage) {
        ToastAndroid.show(result.errorMessage, ToastAndroid.SHORT);
      }
    }
  }, [rootNav, snap.linked]);

  if (snap.status === 'syncing') {
    return (
      <View
        accessibilityLabel="Menyinkronkan data"
        style={{ width: 48, height: 48, justifyContent: 'center', alignItems: 'center' }}>
        <ActivityIndicator size={20} color={theme.colors.primary} />
      </View>
    );
  }

  return (
    <Appbar.Action
      icon={
        !snap.linked
          ? 'sync-off'
          : snap.status === 'error'
            ? 'sync-alert'
            : 'sync'
      }
      accessibilityLabel={
        !snap.linked ? 'Buka pengaturan sinkronisasi' : 'Sinkronkan data sekarang'
      }
      onPress={onPress}
    />
  );
}

function Saya() {
  const globalStyles = useGlobalStyles();
  const theme = useTheme();
  return (
    <Drawer.Navigator
      screenOptions={{
        header: props => (
          <Appbar.Header focusable={false}>
            {!Platform.isTV && (
              <Appbar.Action icon="view-headline" onPress={() => props.navigation.openDrawer()} />
            )}
            <Appbar.Content
              focusable={false}
              titleStyle={{ fontWeight: 'bold' }}
              title={
                typeof props.options.headerTitle === 'string'
                  ? props.options.headerTitle
                  : (props.options.title ?? '')
              }
            />
            <SayaSyncAction />
          </Appbar.Header>
        ),
        headerTintColor: globalStyles.text.color,
        drawerType: Platform.isTV ? 'permanent' : 'front',
        drawerStyle: {
          width: Platform.isTV ? '25%' : '65%',
        },
        drawerContentStyle: {
          backgroundColor: theme.colors.background,
        },
      }}>
      <Drawer.Screen
        name="History"
        component={History}
        options={{
          title: 'Riwayat',
          drawerIcon: ({ color }) => <MaterialIcons name="history" size={20} color={color} />,
        }}
      />
      <Drawer.Screen
        name="WatchLater"
        component={WatchLater}
        options={{
          title: 'Tonton Nanti',
          drawerIcon: ({ color }) => <Icon name="clock-o" size={20} color={color} />,
        }}
      />
    </Drawer.Navigator>
  );
}

export default memo(Saya);
