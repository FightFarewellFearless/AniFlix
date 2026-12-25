import {
  LinkingOptions,
  NavigationContainer,
  DarkTheme as ReactNavigationDarkTheme,
  DefaultTheme as ReactNavigationDefaultTheme,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  NativeStackNavigationOptions,
} from '@react-navigation/native-stack';
import * as SplashScreen from 'expo-splash-screen';
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Appearance,
  AppState,
  Linking,
  Platform,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { SystemBars } from 'react-native-edge-to-edge';
import ErrorBoundary from 'react-native-error-boundary';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import {
  adaptNavigationTheme,
  Appbar,
  Button,
  Dialog,
  PaperProvider,
  Portal,
} from 'react-native-paper';

import ReactNativeBlobUtil from 'react-native-blob-util';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import SystemNavigationBar from 'react-native-system-navigation-bar';

import { RootStackNavigator } from '@/types/navigation';
import { MDDark, MDLight } from '@assets/MaterialTheme';
import useGlobalStyles from '@assets/style';
import HomeContext from '@component/Home/HomeContext.tsx';
import ErrorScreen from '@component/misc/ErrorScreen';
import FallbackComponent from '@component/misc/FallbackErrorBoundary';
import { navigationRef, replaceAllWith } from '@misc/NavigationService';
import { withSuspenseAndSafeArea } from '@misc/withSuspenseAndSafeArea.tsx';
import { cleanCbzDir } from '@utils/cbzCleaner.ts';
import { CFBypassIsOpenContext, setWebViewOpen } from '@utils/CFBypass';
import SetupComics1 from '@utils/comics1SessionFetcher/SetupComics1.tsx';
import { DatabaseManager } from '@utils/DatabaseManager';
import DialogManager from '@utils/dialogManager';
import { SyncService } from '@utils/sync/syncService';
import { turnstileSolver } from '@utils/turnstile';
import { TVDialog } from '@/misc/TVDialog';

cleanCbzDir();

const { DarkTheme, LightTheme } = adaptNavigationTheme({
  reactNavigationLight: ReactNavigationDefaultTheme,
  reactNavigationDark: ReactNavigationDarkTheme,
});

const CombinedDefaultTheme = {
  ...MDLight,
  ...LightTheme,
  colors: {
    ...LightTheme.colors,
    ...MDLight.colors,
  },
};
const CombinedDarkTheme = {
  ...MDDark,
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    ...MDDark.colors,
  },
};

let CbzReader: React.ComponentType<any>;
let AniDetail: React.ComponentType<any>;
let Home: React.ComponentType<any>;
let Video: React.ComponentType<any>;
let Video_Film: React.ComponentType<any>;
let FailedToConnect: React.ComponentType<any>;
let NeedUpdate: React.ComponentType<any>;
let MovieDetail: React.ComponentType<any>;
let FilmDetail: React.ComponentType<any>;
let ComicsDetail: React.ComponentType<any>;
let ComicsReading: React.ComponentType<any>;
let NovelDetail: React.ComponentType<any>;
let NovelReading: React.ComponentType<any>;
let CFBypassWebView: React.ComponentType<any>;
let TurnstileWebView: React.ComponentType<any>;
let Connecting: React.ComponentType<any>;
let FromUrl: React.ComponentType<any>;
let SeeMore: React.ComponentType<any>;
let SyncSettings: React.ComponentType<any>;

if (__DEV__) {
  CbzReader = require('@component/WatchNRead/CbzReader.tsx').default;
  AniDetail = require('@component/EpisodeDetail/AniDetail').default;
  Home = require('@component/Home/Home').default;
  Video = require('@component/WatchNRead/Video').default;
  Video_Film = require('@component/WatchNRead/Video_Film').default;
  FailedToConnect = require('@component/NeedAttention/FailedToConnect').default;
  NeedUpdate = require('@component/NeedAttention/NeedUpdate').default;
  MovieDetail = require('@component/EpisodeDetail/MovieDetail').default;
  FilmDetail = require('@component/EpisodeDetail/FilmDetail').default;
  ComicsDetail = require('@component/EpisodeDetail/ComicsDetail').default;
  ComicsReading = require('@component/WatchNRead/ComicsReading').default;
  NovelDetail = require('@component/EpisodeDetail/NovelDetail').default;
  NovelReading = require('@component/WatchNRead/NovelReading').default;
  CFBypassWebView = require('@utils/CFBypassWebview').default;
  TurnstileWebView = require('@utils/TurnstileWebView').default;
  Connecting = require('@component/Loading Screen/Connect').default;
  FromUrl = require('@component/Loading Screen/FromUrl').default;
  SeeMore = require('@component/Home/SeeMore').default;
  SyncSettings = require('@component/Home/Utilitas/SyncSettings').default;
} else {
  CbzReader = lazy(() => import('@component/WatchNRead/CbzReader.tsx'));
  AniDetail = lazy(() => import('@component/EpisodeDetail/AniDetail'));
  Home = lazy(() => import('@component/Home/Home'));
  Video = lazy(() => import('@component/WatchNRead/Video'));
  Video_Film = lazy(() => import('@component/WatchNRead/Video_Film'));
  FailedToConnect = lazy(() => import('@component/NeedAttention/FailedToConnect'));
  NeedUpdate = lazy(() => import('@component/NeedAttention/NeedUpdate'));
  MovieDetail = lazy(() => import('@component/EpisodeDetail/MovieDetail'));
  FilmDetail = lazy(() => import('@component/EpisodeDetail/FilmDetail'));
  ComicsDetail = lazy(() => import('@component/EpisodeDetail/ComicsDetail'));
  ComicsReading = lazy(() => import('@component/WatchNRead/ComicsReading'));
  NovelDetail = lazy(() => import('@component/EpisodeDetail/NovelDetail'));
  NovelReading = lazy(() => import('@component/WatchNRead/NovelReading'));
  CFBypassWebView = lazy(() => import('@utils/CFBypassWebview'));
  TurnstileWebView = lazy(() => import('@utils/TurnstileWebView'));
  Connecting = lazy(() => import('@component/Loading Screen/Connect'));
  FromUrl = lazy(() => import('@component/Loading Screen/FromUrl'));
  SeeMore = lazy(() => import('@component/Home/SeeMore'));
  SyncSettings = lazy(() => import('@component/Home/Utilitas/SyncSettings'));
}

SplashScreen.preventAutoHideAsync();

const Stack = createNativeStackNavigator<RootStackNavigator>();

const linking: LinkingOptions<RootStackNavigator> = {
  prefixes: ['aniflix://'],
  config: {
    initialRouteName: 'connectToServer',
    screens: {
      CbzReader: 'cbzReader',
    },
  },

  async getInitialURL() {
    const url = await Linking.getInitialURL();
    if (
      url &&
      (url.startsWith('file://') || url.startsWith('content://')) &&
      (await ReactNativeBlobUtil.fs.stat(url)).filename.endsWith('.cbz')
    ) {
      const encodedUrl = encodeURIComponent(url);
      return `aniflix://cbzReader?fileUrl=${encodedUrl}`;
    }
    return null;
  },

  subscribe(listener) {
    const onReceiveURL = async ({ url }: { url: string }) => {
      if (
        url &&
        (url.startsWith('file://') || url.startsWith('content://')) &&
        (await ReactNativeBlobUtil.fs.stat(url)).filename.endsWith('.cbz')
      ) {
        const encodedUrl = encodeURIComponent(url);
        listener(`aniflix://cbzReader?fileUrl=${encodedUrl}`);
      }
    };

    const subscription = Linking.addEventListener('url', onReceiveURL);
    return () => subscription.remove();
  },
};

// Handle JavaScript Error globally
if (!__DEV__) {
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    if (error instanceof Error && isFatal) {
      replaceAllWith('ErrorScreen', { error });
    }
  });
}

type Screens = {
  name: keyof RootStackNavigator;
  component: (props: any) => React.JSX.Element;
  options?: NativeStackNavigationOptions;
}[];

const screens: Screens = [
  { name: 'CbzReader', component: withSuspenseAndSafeArea(CbzReader, true, true) },
  { name: 'Home', component: withSuspenseAndSafeArea(Home, false), options: undefined },
  { name: 'AnimeDetail', component: withSuspenseAndSafeArea(AniDetail, false), options: undefined },
  {
    name: 'MovieDetail',
    component: withSuspenseAndSafeArea(MovieDetail, false),
    options: undefined,
  },
  {
    name: 'FilmDetail',
    component: withSuspenseAndSafeArea(FilmDetail, false),
    options: undefined,
  },
  {
    name: 'ComicsDetail',
    component: withSuspenseAndSafeArea(ComicsDetail, false),
    options: undefined,
  },
  {
    name: 'ComicsReading',
    component: withSuspenseAndSafeArea(ComicsReading, true, true),
    options: undefined,
  },
  {
    name: 'NovelDetail',
    component: withSuspenseAndSafeArea(NovelDetail, false),
    options: undefined,
  },
  {
    name: 'NovelReading',
    component: withSuspenseAndSafeArea(NovelReading, true, true),
    options: undefined,
  },
  { name: 'FromUrl', component: withSuspenseAndSafeArea(FromUrl), options: { headerShown: true } },
  { name: 'Video', component: withSuspenseAndSafeArea(Video, false), options: undefined },
  { name: 'Video_Film', component: withSuspenseAndSafeArea(Video_Film, false), options: undefined },
  { name: 'connectToServer', component: withSuspenseAndSafeArea(Connecting), options: undefined },
  { name: 'NeedUpdate', component: withSuspenseAndSafeArea(NeedUpdate), options: undefined },
  {
    name: 'FailedToConnect',
    component: withSuspenseAndSafeArea(FailedToConnect),
    options: undefined,
  },
  {
    name: 'SeeMore',
    component: withSuspenseAndSafeArea(SeeMore, false),
    options: { headerShown: true },
  },
  {
    name: 'SyncSettings',
    component: withSuspenseAndSafeArea(SyncSettings, false),
    options: { headerShown: true, headerTitle: 'Sinkronisasi Perangkat' },
  },
  {
    name: 'ErrorScreen',
    component: ErrorScreen,
  },
];

function App() {
  const [isOpen, setIsOpen] = useState(false);
  const [cfUrl, setCfUrl] = useState('');
  const successCallbackRef = useRef<(() => void) | undefined>(() => undefined);

  const colorScheme = useColorScheme();
  const globalStyles = useGlobalStyles();

  useEffect(() => {
    setWebViewOpen.openWebViewCF = (
      isOpenCF: boolean,
      url: string,
      successCallback?: () => void,
    ) => {
      setIsOpen(isOpenCF);
      setCfUrl(url);
      successCallbackRef.current = successCallback;
    };
  }, []);

  // The Turnstile WebView is only mounted while a token is needed (plus a short
  // grace period for retries and quick episode switches). It is unmounted when
  // idle, so a long movie does not keep a browser engine in memory. Cookies are
  // kept by the WebView cookie manager, so the next solve is usually invisible.
  const [turnstileSession, setTurnstileSession] = useState<{
    siteKey: string;
    action: string;
    pageUrl: string;
  } | null>(null);
  const [turnstileRequestId, setTurnstileRequestId] = useState(0);
  const [turnstileVisible, setTurnstileVisible] = useState(false);
  const turnstileRequestIdRef = useRef(0);
  const turnstileIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnstileKeepAliveRef = useRef(60_000);
  const turnstileInteractionSeenRef = useRef(false);
  const turnstilePendingRef = useRef<{
    requestId: number;
    resolve: (token: string) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
  } | null>(null);

  const clearTurnstileIdleTimer = useCallback(() => {
    if (turnstileIdleTimerRef.current) {
      clearTimeout(turnstileIdleTimerRef.current);
      turnstileIdleTimerRef.current = null;
    }
  }, []);

  const scheduleTurnstileIdle = useCallback(() => {
    clearTurnstileIdleTimer();
    turnstileIdleTimerRef.current = setTimeout(() => {
      turnstileIdleTimerRef.current = null;
      if (turnstilePendingRef.current) return;
      setTurnstileSession(null);
    }, turnstileKeepAliveRef.current);
  }, [clearTurnstileIdleTimer]);

  const settleTurnstile = useCallback(
    (requestId: number, token?: string, error?: Error) => {
      const pending = turnstilePendingRef.current;
      if (!pending || pending.requestId !== requestId) return;
      turnstilePendingRef.current = null;
      setTurnstileVisible(false);
      pending.cleanup();
      if (token) pending.resolve(token);
      else pending.reject(error ?? new Error('Verifikasi dibatalkan'));
      scheduleTurnstileIdle();
    },
    [scheduleTurnstileIdle],
  );

  useEffect(() => {
    return () => clearTurnstileIdleTimer();
  }, [clearTurnstileIdleTimer]);

  useEffect(() => {
    // Free the WebView engine when the app is not visible. Never do this while a
    // token request is in flight: the user may be solving an interactive challenge.
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        SyncService.onAppForeground().catch(() => {});
        return;
      }
      if (state !== 'background') return;
      SyncService.onAppBackground().catch(() => {});
      if (turnstilePendingRef.current) return;
      clearTurnstileIdleTimer();
      setTurnstileSession(null);
    });
    return () => subscription.remove();
  }, [clearTurnstileIdleTimer]);

  useEffect(() => {
    turnstileSolver.solve = (siteKey, action, pageUrl, signal) =>
      new Promise<string>((resolve, reject) => {
        const previous = turnstilePendingRef.current;
        if (previous) {
          turnstilePendingRef.current = null;
          previous.cleanup();
          const superseded = new Error('Aborted');
          superseded.name = 'AbortError';
          previous.reject(superseded);
        }

        const requestId = ++turnstileRequestIdRef.current;
        let timer: ReturnType<typeof setTimeout> | undefined;
        clearTurnstileIdleTimer();
        setTurnstileVisible(false);

        const onAbort = () => settleTurnstile(requestId, undefined, new Error('Aborted'));
        const cleanup = () => {
          signal?.removeEventListener('abort', onAbort);
          if (timer) clearTimeout(timer);
        };

        turnstilePendingRef.current = { requestId, resolve, reject, cleanup };
        setTurnstileSession(current =>
          current &&
          current.siteKey === siteKey &&
          current.action === action &&
          current.pageUrl === pageUrl
            ? current
            : { siteKey, action, pageUrl },
        );
        setTurnstileRequestId(requestId);

        timer = setTimeout(
          () =>
            settleTurnstile(
              requestId,
              undefined,
              new Error('Verifikasi timeout, silakan coba lagi'),
            ),
          120000,
        );

        if (signal?.aborted) {
          settleTurnstile(requestId, undefined, new Error('Aborted'));
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
      });
  }, [clearTurnstileIdleTimer, settleTurnstile]);

  const handleTurnstileToken = useCallback(
    (requestId: number, token: string) => settleTurnstile(requestId, token),
    [settleTurnstile],
  );
  const handleTurnstileError = useCallback(
    (requestId: number, error: Error) => settleTurnstile(requestId, undefined, error),
    [settleTurnstile],
  );
  const handleTurnstileInteractive = useCallback((requestId: number) => {
    const pending = turnstilePendingRef.current;
    if (!pending || pending.requestId !== requestId) return;
    if (!turnstileInteractionSeenRef.current) {
      // Cloudflare asked for interaction once. Keep the browser context around
      // longer so the rest of this session does not get challenged repeatedly.
      turnstileInteractionSeenRef.current = true;
      turnstileKeepAliveRef.current = 10 * 60_000;
    }
    setTurnstileVisible(true);
  }, []);
  const handleTurnstileCancel = useCallback(() => {
    const pending = turnstilePendingRef.current;
    if (!pending) return;
    settleTurnstile(pending.requestId, undefined, new Error('Verifikasi dibatalkan'));
  }, [settleTurnstile]);

  useEffect(() => {
    const colorSchemeValue = DatabaseManager.getSync('colorScheme');
    if (
      colorSchemeValue !== 'auto' &&
      (colorSchemeValue === 'light' || colorSchemeValue === 'dark')
    ) {
      Appearance.setColorScheme(colorSchemeValue);
    }
    SystemBars.setHidden(false);
    SystemNavigationBar.setImmersive('sticky', false);
    SystemNavigationBar.show('both');
    SplashScreen.hideAsync();
  }, []);

  useEffect(() => {
    SystemBars.setStyle(colorScheme === 'dark' ? 'light' : 'dark');
  }, [colorScheme]);

  // Dialog related
  const [dialogVisible, setDialogVisible] = useState(false);
  const [dialogContent, setDialogContent] = useState({
    title: '',
    message: '',
    buttons: [] as { text: string; onPress: () => void }[],
  });
  useEffect(() => {
    DialogManager.setupDialog(setDialogVisible, setDialogContent);
  }, []);

  const firstDialogButtonRef = useRef<View>(null);

  useEffect(() => {
    if (dialogVisible && firstDialogButtonRef.current) {
      firstDialogButtonRef.current.focus();
    }
  }, [dialogVisible]);

  return (
    <SafeAreaProvider>
      <KeyboardProvider>
        <ErrorBoundary FallbackComponent={FallbackComponent}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <HomeContext>
              <PaperProvider theme={colorScheme === 'dark' ? MDDark : MDLight}>
                <NavigationContainer
                  linking={linking}
                  ref={navigationRef}
                  theme={colorScheme === 'dark' ? CombinedDarkTheme : CombinedDefaultTheme}>
                  {Platform.isTV ? (
                    <TVDialog
                      visible={dialogVisible}
                      dismissableBackButton={true}
                      onDismiss={() => setDialogVisible(false)}
                      title={dialogContent.title}
                      message={dialogContent.message}
                      buttons={dialogContent.buttons}
                      firstDialogButtonRef={firstDialogButtonRef}
                    />
                  ) : (
                    <Portal>
                      <Dialog
                        visible={dialogVisible}
                        dismissable={false}
                        dismissableBackButton
                        onDismiss={() => setDialogVisible(false)}>
                        <Dialog.Title>{dialogContent.title}</Dialog.Title>
                        <Dialog.Content>
                          <Text style={globalStyles.text}>{dialogContent.message}</Text>
                        </Dialog.Content>
                        <Dialog.Actions>
                          {dialogContent.buttons.map((button, index) => (
                            <Button
                              key={index}
                              onPress={() => {
                                button.onPress();
                                setDialogVisible(false);
                              }}>
                              {button.text}
                              {/* WORKAROUND FOR TEXT CLIPPING ON ANDROID 15+ */}
                              {typeof Platform.Version === 'number' && Platform.Version >= 35
                                ? ' '
                                : ''}
                            </Button>
                          ))}
                        </Dialog.Actions>
                      </Dialog>
                    </Portal>
                  )}
                  <Stack.Navigator
                    initialRouteName="connectToServer"
                    screenOptions={{
                      headerShown: Platform.isTV,
                      header: props => (
                        <Appbar.Header>
                          {props.back && (
                            <Appbar.BackAction
                              onPress={() => {
                                props.navigation.goBack();
                              }}
                            />
                          )}
                          <Appbar.Content
                            titleStyle={{ fontWeight: 'bold' }}
                            title={
                              typeof props.options.headerTitle === 'string'
                                ? props.options.headerTitle
                                : ''
                            }
                          />
                        </Appbar.Header>
                      ),
                    }}>
                    {screens.map(({ name, component, options }) => (
                      <Stack.Screen key={name} name={name} options={options}>
                        {component}
                      </Stack.Screen>
                    ))}
                  </Stack.Navigator>
                  <CFBypassIsOpenContext
                    value={useMemo(
                      () => ({
                        isOpen,
                        url: cfUrl,
                        setIsOpen,
                        successCallback: successCallbackRef,
                      }),
                      [isOpen, cfUrl],
                    )}>
                    {isOpen && (
                      <Suspense>
                        <CFBypassWebView />
                      </Suspense>
                    )}
                  </CFBypassIsOpenContext>
                  {turnstileSession && (
                    <Suspense fallback={null}>
                      <TurnstileWebView
                        key={`${turnstileSession.siteKey}|${turnstileSession.action}|${turnstileSession.pageUrl}`}
                        siteKey={turnstileSession.siteKey}
                        action={turnstileSession.action}
                        pageUrl={turnstileSession.pageUrl}
                        requestId={turnstileRequestId}
                        visible={turnstileVisible}
                        onToken={handleTurnstileToken}
                        onInteractive={handleTurnstileInteractive}
                        onError={handleTurnstileError}
                        onCancel={handleTurnstileCancel}
                      />
                    </Suspense>
                  )}
                  <SetupComics1 />
                  {__DEV__ && (
                    <View style={styles.Dev} pointerEvents="none">
                      <Text style={[globalStyles.text, styles.DevText]}>Dev</Text>
                    </View>
                  )}
                </NavigationContainer>
              </PaperProvider>
            </HomeContext>
          </GestureHandlerRootView>
        </ErrorBoundary>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  Dev: {
    position: 'absolute',
    bottom: 40,
    zIndex: 100,
    backgroundColor: '#c2c2047e',
    padding: 5,
    paddingHorizontal: 20,
    borderTopRightRadius: 40,
    borderBottomLeftRadius: 40,
  },
  DevText: {
    fontWeight: 'bold',
    fontSize: 17,
  },
});

export default App;
