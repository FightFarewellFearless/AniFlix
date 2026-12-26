import FontAwesomeIcon from '@react-native-vector-icons/fontawesome';
import Icon from '@react-native-vector-icons/material-design-icons';
import { DrawerScreenProps } from '@react-navigation/drawer';
import { StackActions, useFocusEffect } from '@react-navigation/native';
import {
  FlashList,
  FlashListRef,
  ListRenderItemInfo,
  useRecyclingState,
} from '@shopify/flash-list';
import moment from 'moment';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTheme } from 'react-native-paper';
import Animated, {
  useAnimatedProps,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { URL } from 'react-native-url-polyfill';

import { HistoryItemKey } from '@/types/databaseTarget';
import { HistoryJSON } from '@/types/historyJSON';
import { SayaDrawerNavigator } from '@/types/navigation';
import useGlobalStyles, { darkText } from '@assets/style';
import ImageLoading from '@component/misc/ImageLoading';
import { DatabaseManager, useModifiedKeyValueIfFocused } from '@utils/DatabaseManager';
import DialogManager from '@utils/dialogManager';
import { canonicalKeyFromHistoryStorageKey } from '@utils/sync/syncMerge';
import { SyncService } from '@utils/sync/syncService';

export const HistoryDatabaseCache = new Map<HistoryItemKey, HistoryJSON>();

export function clearHistoryDatabaseCache(keys?: string[]) {
  if (!keys || keys.length === 0) {
    HistoryDatabaseCache.clear();
    return;
  }
  for (const key of keys) {
    HistoryDatabaseCache.delete(key as HistoryItemKey);
  }
}

SyncService.registerHistoryCacheInvalidator(clearHistoryDatabaseCache);

const AnimatedFlashList = Animated.createAnimatedComponent(
  FlashList as typeof FlashList<HistoryItemKey>,
);

type Props = DrawerScreenProps<SayaDrawerNavigator, 'History'>;

function History(props: Props) {
  const styles = useStyles();
  const globalStyles = useGlobalStyles();
  const data = useModifiedKeyValueIfFocused(
    'historyKeyCollectionsOrder',
    state => JSON.parse(state) as HistoryItemKey[],
  );

  const [searchKeyword, setSearchKeyword] = useState('');
  const searchKeywordDeferred = useDeferredValue(searchKeyword);

  const filteredData = useMemo(() => {
    const getTitleFromKey = (key: string) => {
      const parts = key.split(':');
      parts.shift();
      while (
        parts.length > 0 &&
        (parts[parts.length - 1] === 'true' || parts[parts.length - 1] === 'false')
      ) {
        parts.pop();
      }
      return parts.join(':');
    };
    return data.filter(item =>
      getTitleFromKey(item).toLowerCase().includes(searchKeywordDeferred.toLowerCase()),
    );
  }, [searchKeywordDeferred, data]);
  const flatListRef = useRef<FlashListRef<HistoryItemKey>>(null);

  const scrollLastValue = useSharedValue(0);
  const scrollToTopButtonState = useSharedValue<'hide' | 'show'>('hide');
  const scrollToTopButtonScale = useSharedValue(0);

  const scrollToTopButtonProps = useAnimatedProps(() => ({
    pointerEvents: scrollToTopButtonScale.get() <= 0.3 ? ('none' as const) : ('auto' as const),
  }));
  const buttonTransformStyle = useAnimatedStyle(() => {
    return {
      transform: [
        {
          scale: scrollToTopButtonScale.get(),
        },
      ],
    };
  });

  const showScrollToTopButton = useCallback(() => {
    'worklet';
    scrollToTopButtonScale.set(withSpring(1));
  }, [scrollToTopButtonScale]);
  const hideScrollToTopButton = useCallback(() => {
    'worklet';
    scrollToTopButtonScale.set(withSpring(0));
  }, [scrollToTopButtonScale]);

  const scrollHandler = useAnimatedScrollHandler(
    event => {
      const value = event.contentOffset.y;
      if (value <= 100) {
        if (scrollToTopButtonState.get() === 'show') {
          hideScrollToTopButton();
        }
        scrollToTopButtonState.set('hide');
      } else if (value < scrollLastValue.get() && scrollToTopButtonState.get() === 'hide') {
        showScrollToTopButton();
        scrollToTopButtonState.set('show');
      } else if (value > scrollLastValue.get() && scrollToTopButtonState.get() === 'show') {
        hideScrollToTopButton();
        scrollToTopButtonState.set('hide');
      }
      scrollLastValue.set(value);
    },
    [hideScrollToTopButton, scrollLastValue, scrollToTopButtonState, showScrollToTopButton],
  );

  const deleteHistory = useCallback(async (key: HistoryItemKey) => {
    await DatabaseManager.mutate(async tx => {
      let keyOrder: HistoryItemKey[] = [];
      try {
        const parsed = JSON.parse((await tx.get('historyKeyCollectionsOrder')) ?? '[]');
        if (Array.isArray(parsed)) {
          keyOrder = parsed as HistoryItemKey[];
        }
      } catch {
        keyOrder = [];
      }
      const keyIndex = keyOrder.findIndex(z => z === key);
      if (keyIndex !== -1) {
        keyOrder.splice(keyIndex, 1);
        await tx.setBatch({ historyKeyCollectionsOrder: JSON.stringify(keyOrder) }, [key]);
        HistoryDatabaseCache.delete(key);
        const canonicalKey = canonicalKeyFromHistoryStorageKey(key);
        if (canonicalKey) {
          SyncService.recordHistoryDeletion(canonicalKey);
        }
      }
    });
  }, []);

  const keyExtractor = useCallback((item: HistoryItemKey, _index: number) => item, []);

  const renderFlatList = useCallback(
    ({ item }: ListRenderItemInfo<HistoryItemKey>) => {
      return (
        <RenderList
          keyItem={item}
          deleteHistory={deleteHistory}
          globalStyles={globalStyles}
          props={props}
          styles={styles}
        />
      );
    },
    [deleteHistory, globalStyles, props, styles],
  );

  const scrollToTop = useCallback(() => {
    flatListRef.current?.scrollToOffset({
      animated: true,
      offset: 0,
    });
  }, []);

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.searchInputView}>
        <TextInput
          style={styles.searchInput}
          placeholder="Cari judul anime..."
          placeholderTextColor={globalStyles.text.color}
          value={searchKeyword}
          onChangeText={setSearchKeyword}
        />
        {searchKeyword !== searchKeywordDeferred && (
          <ActivityIndicator color={globalStyles.text.color} />
        )}
        <TouchableOpacity
          style={{ alignSelf: 'center' }}
          onPress={() => {
            setSearchKeyword('');
          }}>
          <FontAwesomeIcon name="times" size={20} color={globalStyles.text.color} />
        </TouchableOpacity>
      </View>
      <View style={styles.historyContainer}>
        <AnimatedFlashList
          data={filteredData}
          // fix: weird flashlist crash (undefined) (might be related to concurrent render)
          key={searchKeywordDeferred}
          ref={flatListRef}
          keyExtractor={keyExtractor}
          onScroll={scrollHandler}
          removeClippedSubviews={true}
          extraData={styles}
          renderItem={renderFlatList}
          ListHeaderComponent={() =>
            data.length > 0 && (
              <View>
                {searchKeywordDeferred !== '' && (
                  <Text style={[globalStyles.text, styles.searchKeywordText]}>
                    Menampilkan hasil untuk : {searchKeywordDeferred} ({filteredData.length})
                  </Text>
                )}
                <Text style={[globalStyles.text, { margin: 10 }]}>
                  Jumlah histori tontonan kamu:{' '}
                  <Text style={{ fontWeight: 'bold' }}>{data.length}</Text>
                </Text>
              </View>
            )
          }
          ListEmptyComponent={() => (
            <View style={styles.noHistory}>
              <Text style={[globalStyles.text]}>Tidak ada histori tontonan</Text>
            </View>
          )}
        />
        <Animated.View
          style={[styles.scrollToTopView, buttonTransformStyle]}
          animatedProps={scrollToTopButtonProps}>
          <TouchableOpacity style={styles.scrollToTop} onPress={scrollToTop}>
            <View style={styles.scrollToTopIcon}>
              <Icon name="arrow-up" color={darkText} size={25} />
            </View>
          </TouchableOpacity>
        </Animated.View>
      </View>
    </View>
  );
}

const RenderList = memo(function RenderList({
  keyItem,
  styles,
  globalStyles,
  props,
  deleteHistory,
}: {
  keyItem: HistoryItemKey;
  props: Props;
  styles: ReturnType<typeof useStyles>;
  globalStyles: ReturnType<typeof useGlobalStyles>;
  deleteHistory: (key: HistoryItemKey) => Promise<void>;
}) {
  const currentItem = useRef(keyItem);
  currentItem.current = keyItem;
  const [item, setItem] = useRecyclingState<HistoryJSON | undefined>(
    () => HistoryDatabaseCache.get(keyItem),
    [keyItem],
  );

  const fetchItem = useCallback(() => {
    DatabaseManager.get(keyItem).then(value => {
      if (currentItem.current !== keyItem) return;
      if (!value) {
        HistoryDatabaseCache.delete(keyItem);
        setItem(undefined);
        return;
      }
      try {
        const historyDb = JSON.parse(value) as HistoryJSON;
        HistoryDatabaseCache.set(keyItem, historyDb);
        // startTransition(() => {
        setItem(historyDb);
        // });
      } catch {
        HistoryDatabaseCache.delete(keyItem);
        setItem(undefined);
      }
    });
  }, [keyItem, setItem]);
  const currentFetchItem = useRef(fetchItem);
  currentFetchItem.current = fetchItem;

  const currentKeyItem = useRef(keyItem);
  currentKeyItem.current = keyItem;

  useEffect(() => {
    currentFetchItem.current();
  }, [keyItem]);
  useFocusEffect(
    useCallback(() => {
      currentFetchItem.current();
      const listener = DatabaseManager.listenOnValueChanged(key => {
        if (key === currentKeyItem.current) {
          currentFetchItem.current();
        }
      });
      return () => listener.remove();
    }, []),
  );

  return (
    <TouchableOpacity
      // entering={FadeInRight}
      // exiting={FadeOutLeft}
      // layout={LinearTransition}
      style={styles.listContainerButton}
      disabled={!item}
      onPress={() => {
        props.navigation.dispatch(
          StackActions.push('FromUrl', {
            title: item?.title,
            link: item?.link,
            historyData: item,
            type: new URL(item?.link ?? '').hostname!?.includes('idlix')
              ? 'film'
              : item?.isMovie
                ? 'movie'
                : item?.isComics
                  ? 'comics'
                  : item?.isNovel
                    ? 'novel'
                    : 'anime',
          }),
        );
      }}>
      <ImageLoading
        resizeMode="stretch"
        source={{ uri: item?.thumbnailUrl }}
        style={styles.listImage}
      />

      <View style={styles.listInfoContainer}>
        <View style={{ flexDirection: 'row' }}>
          <View style={styles.listWatchTime}>
            <Text style={[globalStyles.text, styles.listDateText]}>
              {item?.date &&
                moment
                  .duration(moment(Date.now()).diff(item.date, 'seconds'), 'seconds')
                  .humanize() +
                  moment(item.date).format('[ yang lalu] [\n]DD-MMMM-YYYY [pukul] HH:mm')}
            </Text>
          </View>

          <View style={styles.deleteContainer}>
            <TouchableOpacity
              disabled={!item}
              style={styles.deleteButton}
              hitSlop={5}
              onPress={() => {
                DialogManager.alert(
                  'Yakin?',
                  'Yakin kamu ingin menghapus "' + item?.title?.trim() + '" dari histori?',
                  [
                    {
                      text: 'Tidak',
                      onPress: () => null,
                    },
                    {
                      text: 'Ya',
                      onPress: () => deleteHistory(keyItem),
                    },
                  ],
                );
              }}>
              <Icon name="delete-forever" size={21} style={styles.deleteIcon} />
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.listTitle}>
          <Text style={[{ flexShrink: 1 }, globalStyles.text]}>{item?.title}</Text>
        </View>

        <View style={{ flexDirection: 'row' }}>
          <View style={styles.listEpisodeAndPart}>
            <Text style={styles.listEpisode}>
              {item?.isComics && (
                <View
                  style={{
                    backgroundColor: '#00586e',
                    borderRadius: 4,
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                  }}>
                  <Text
                    style={[
                      styles.listEpisode,
                      { color: '#ffffff', fontWeight: 'bold', fontSize: 12 },
                    ]}>
                    Komik
                  </Text>
                </View>
              )}{' '}
              {item?.isNovel && (
                <View
                  style={{
                    backgroundColor: '#a000a0',
                    borderRadius: 4,
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                  }}>
                  <Text
                    style={[
                      styles.listEpisode,
                      { color: '#ffffff', fontWeight: 'bold', fontSize: 12 },
                    ]}>
                    Novel
                  </Text>
                </View>
              )}{' '}
              {item?.isMovie && (
                <View
                  style={{
                    backgroundColor: '#ff7300',
                    borderRadius: 4,
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                  }}>
                  <Text
                    style={[
                      styles.listEpisode,
                      { color: '#ffffff', fontWeight: 'bold', fontSize: 12 },
                    ]}>
                    Movie
                  </Text>
                </View>
              )}{' '}
              {item?.episode}
            </Text>
          </View>

          {item?.lastDuration !== undefined && (
            <View style={styles.lastDuration}>
              <Text style={[globalStyles.text, styles.lastDurationText]}>
                <FontAwesomeIcon
                  name={item?.isComics || item?.isNovel ? 'book' : 'clock-o'}
                  size={16}
                  color={globalStyles.text.color}
                />{' '}
                {item?.isNovel
                  ? `Scroll ${item?.lastDuration}%`
                  : item?.isComics
                    ? 'Halaman ' + (item?.lastDuration + 1)
                    : formatTimeFromSeconds(item?.lastDuration)}
              </Text>
            </View>
          )}
        </View>
      </View>
    </TouchableOpacity>
  );
});

function formatTimeFromSeconds(seconds: number) {
  const duration = moment.duration(seconds, 'seconds');
  const hours = duration.hours();
  const minutes = duration.minutes();
  const secondsResult = duration.seconds();

  const formattedTime = `${hours.toString().padStart(2, '0')}:${minutes
    .toString()
    .padStart(2, '0')}:${secondsResult.toString().padStart(2, '0')}`;
  return formattedTime;
}

function useStyles() {
  const theme = useTheme();
  const globalStyles = useGlobalStyles();
  return useMemo(
    () =>
      StyleSheet.create({
        historyContainer: {
          overflow: 'hidden',
          flex: 1,
        },
        scrollToTopView: {
          position: 'absolute',
          bottom: 40,
          right: 10,
          zIndex: 1,
        },
        scrollToTop: {
          height: 50,
          width: 50,
          borderRadius: 100,
          backgroundColor: 'rgb(0, 47, 109)',
          elevation: 3,
          shadowColor: 'white',
        },
        scrollToTopIcon: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
        },
        listContainerButton: {
          flexDirection: 'row',
          marginVertical: 5,
          backgroundColor: theme.colors.surface,
          borderWidth: 0.2,
          borderColor: theme.colors.onSurfaceVariant,
          borderRadius: 16,
          elevation: 5,
        },
        listImage: {
          width: 80,
          height: 140,
          borderTopLeftRadius: 16,
          borderBottomLeftRadius: 16,
          marginRight: 7,
        },
        listInfoContainer: {
          flexDirection: 'column',
          flex: 1,
        },
        listTitle: {
          flexShrink: 1,
          justifyContent: 'center',
          flex: 1,
        },
        listEpisodeAndPart: {
          justifyContent: 'flex-start',
          flexDirection: 'row',
          gap: 5,
          flex: 1,
          flexShrink: 1,
        },
        listEpisode: {
          color: theme.colors.secondary,
          fontSize: 13,
          fontWeight: 'bold',
        },
        listPart: {
          fontSize: 12,
          color: 'red',
        },
        lastDuration: {
          justifyContent: 'flex-end',
          marginRight: 4,
        },
        lastDurationText: {
          fontSize: 13,
          fontStyle: 'italic',
        },
        listWatchTime: {
          flex: 1,
        },
        listDateText: {
          color: theme.colors.onSecondaryContainer,
          opacity: 0.8,
          fontSize: 12,
          fontWeight: 'bold',
        },
        deleteContainer: {},
        deleteButton: {
          backgroundColor: theme.colors.errorContainer,
          borderRadius: 5,
          padding: 2,
        },
        deleteIcon: {
          color: theme.colors.onErrorContainer,
        },
        noHistory: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
        },
        searchInputView: {
          height: 40,
          borderColor: 'gray',
          borderWidth: 1,
          borderRadius: 8,
          margin: 10,
          paddingHorizontal: 10,
          flexDirection: 'row',
          alignItems: 'center',
        },
        searchInput: {
          color: globalStyles.text.color,
          flex: 1,
        },
        searchKeywordText: {
          opacity: 0.8,
          fontStyle: 'italic',
          textDecorationLine: 'underline',
          textDecorationColor: globalStyles.text.color,
        },
      }),
    [globalStyles.text.color, theme],
  );
}

export default memo(History);
