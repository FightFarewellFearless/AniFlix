import Icon from '@react-native-vector-icons/material-design-icons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import moment from 'moment';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  ToastAndroid,
  TVFocusGuideView,
  View,
} from 'react-native';
import {
  ActivityIndicator,
  Button,
  Divider,
  List,
  Modal,
  Portal,
  Surface,
  Switch,
  useTheme,
} from 'react-native-paper';

import { RootStackNavigator } from '@/types/navigation';
import { formatPairingCode } from '@utils/sync/syncCrypto';
import { InitialSyncChoice, SyncScopes } from '@utils/sync/syncMerge';
import {
  HostPairingSession,
  PairingConflictPreview,
  SyncService,
  SyncStateSnapshot,
} from '@utils/sync/syncService';

type Props = NativeStackScreenProps<RootStackNavigator, 'SyncSettings'>;

const SCOPE_ITEMS: { key: keyof SyncScopes; title: string; description: string }[] = [
  {
    key: 'history',
    title: 'Riwayat tonton dan baca',
    description: 'Episode atau chapter terakhir, resolusi, dan posisi durasi atau halaman',
  },
  {
    key: 'watchLater',
    title: 'Tonton nanti',
    description: 'Daftar judul yang disimpan untuk ditonton atau dibaca nanti',
  },
  {
    key: 'searchHistory',
    title: 'Riwayat pencarian',
    description: 'Kata kunci pencarian yang pernah dikirim',
  },
  {
    key: 'settings',
    title: 'Pengaturan umum',
    description: 'Tema, mode mixing audio, info baterai dan waktu, serta notifikasi PiP',
  },
];

function formatLastSync(timestamp: number | null): string {
  if (!timestamp) return 'Belum pernah disinkronkan';
  return moment(timestamp).format('DD MMMM YYYY, HH:mm');
}

function formatCountdown(expiresAt: number, nowMs: number): string {
  const remainingSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  const min = Math.floor(remainingSec / 60);
  const sec = remainingSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function SyncSettings(_props: Props) {
  const theme = useTheme();
  const [snap, setSnap] = useState<SyncStateSnapshot>(() => SyncService.getSnapshot());
  const [hostSession, setHostSession] = useState<HostPairingSession | null>(null);
  const [hostLoading, setHostLoading] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [hostStatusText, setHostStatusText] = useState('Menunggu perangkat lain memasukkan kode...');
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [joinVisible, setJoinVisible] = useState(false);
  const [joinInput, setJoinInput] = useState('');
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [conflictPreview, setConflictPreview] = useState<PairingConflictPreview | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [unlinkVisible, setUnlinkVisible] = useState(false);

  const hostSessionRef = useRef<HostPairingSession | null>(null);
  hostSessionRef.current = hostSession;

  useEffect(() => {
    SyncService.init().catch(() => {});
    return SyncService.subscribe(setSnap);
  }, []);

  const showToast = useCallback((message: string) => {
    if (Platform.OS === 'android') {
      ToastAndroid.show(message, ToastAndroid.SHORT);
    }
  }, []);

  const closeHostModal = useCallback(async () => {
    const active = hostSessionRef.current;
    setHostSession(null);
    setHostError(null);
    setHostLoading(false);
    if (active) {
      await SyncService.cancelPairingSession(active.pairingId);
    }
  }, []);

  const openHostPairing = useCallback(async () => {
    setHostError(null);
    setHostLoading(true);
    setHostStatusText('Menyiapkan kode pairing...');
    setHostSession(null);
    try {
      const session = await SyncService.createPairingSession();
      setHostSession(session);
      setNowTick(Date.now());
      setHostStatusText('Menunggu perangkat lain memasukkan kode...');
    } catch (err: any) {
      setHostError(err?.message || 'Gagal membuat kode pairing.');
    } finally {
      setHostLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hostSession) return;
    let cancelled = false;

    const tickInterval = setInterval(() => {
      setNowTick(Date.now());
    }, 1000);

    const pollInterval = setInterval(async () => {
      if (cancelled) return;
      try {
        const state = await SyncService.pollPairingStatus(hostSession.pairingId);
        if (cancelled) return;
        if (state.status === 'claimed') {
          cancelled = true;
          clearInterval(pollInterval);
          clearInterval(tickInterval);
          setHostSession(null);
          showToast('Perangkat berhasil tertaut. Menyinkronkan data...');
          await SyncService.syncNow();
        } else if (state.status === 'expired') {
          cancelled = true;
          clearInterval(pollInterval);
          clearInterval(tickInterval);
          setHostError('Kode pairing kedaluwarsa. Buat kode baru untuk menautkan perangkat.');
        }
      } catch {
        // Keep polling transiently while network recovers before expiry.
      }
    }, 2500);

    const backSub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeHostModal();
      return true;
    });

    return () => {
      cancelled = true;
      clearInterval(tickInterval);
      clearInterval(pollInterval);
      backSub.remove();
    };
  }, [closeHostModal, hostSession, showToast]);

  const handleManualSync = useCallback(async () => {
    const result = await SyncService.syncNow();
    if (result.ok) {
      if (result.reseeded) {
        showToast('Ruang sinkronisasi dibuat ulang dan data diunggah.');
      } else if (result.upToDate) {
        showToast('Data sudah sinkron.');
      } else {
        showToast(
          `Sinkron selesai: ${result.historyCount ?? 0} riwayat, ${result.watchLaterCount ?? 0} tonton nanti.`,
        );
      }
    } else if (result.errorMessage) {
      showToast(result.errorMessage);
    }
  }, [showToast]);

  const handleSubmitJoin = useCallback(async () => {
    setJoinError(null);
    const cleaned = joinInput.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length !== 8) {
      setJoinError('Masukkan 8 karakter kode pairing.');
      return;
    }
    setJoinLoading(true);
    try {
      const outcome = await SyncService.previewPairingJoin(cleaned);
      setJoinVisible(false);
      setJoinInput('');
      if (outcome.kind === 'auto_completed') {
        if (outcome.result.ok) {
          showToast(
            `Tertaut. ${outcome.result.historyCount ?? 0} riwayat dan ${outcome.result.watchLaterCount ?? 0} tonton nanti disinkronkan.`,
          );
        } else {
          showToast(outcome.result.errorMessage || 'Sinkronisasi awal gagal.');
        }
      } else {
        setConflictPreview(outcome.preview);
      }
    } catch (err: any) {
      setJoinError(err?.message || 'Kode pairing gagal digunakan.');
    } finally {
      setJoinLoading(false);
    }
  }, [joinInput, showToast]);

  const handleResolveConflict = useCallback(
    async (choice: InitialSyncChoice) => {
      if (!conflictPreview) return;
      setConflictBusy(true);
      const result = await SyncService.completePairingJoin(conflictPreview, choice);
      setConflictBusy(false);
      setConflictPreview(null);
      if (result.ok) {
        showToast(
          `Tertaut. ${result.historyCount ?? 0} riwayat dan ${result.watchLaterCount ?? 0} tonton nanti tersedia.`,
        );
      } else {
        showToast(result.errorMessage || 'Gagal menyelesaikan sinkronisasi awal.');
      }
    },
    [conflictPreview, showToast],
  );

  const handleConfirmUnlink = useCallback(async () => {
    setUnlinkVisible(false);
    await SyncService.unlink();
    showToast('Tautan sinkronisasi diputuskan. Data lokal tetap aman.');
  }, [showToast]);

  const isSyncing = snap.status === 'syncing';
  const hostExpired = hostSession ? nowTick >= hostSession.expiresAt : false;

  const statusHeading = !snap.linked
    ? 'Belum tertaut'
    : isSyncing
      ? 'Menyinkronkan data...'
      : snap.status === 'error'
        ? 'Sinkronisasi tertunda'
        : snap.dirty
          ? 'Ada perubahan belum diunggah'
          : 'Tautan aktif';

  const statusIcon = !snap.linked
    ? 'link-off'
    : isSyncing
      ? 'sync'
      : snap.status === 'error'
        ? 'alert-circle-outline'
        : snap.dirty
          ? 'cloud-upload-outline'
          : 'check-circle-outline';

  const statusIconColor = !snap.linked
    ? theme.colors.onSurfaceVariant
    : snap.status === 'error'
      ? theme.colors.error
      : theme.colors.primary;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <Surface
          elevation={1}
          style={[
            styles.statusCard,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.outlineVariant,
            },
          ]}>
          <View style={styles.statusHeaderRow}>
            {isSyncing ? (
              <ActivityIndicator size={24} color={theme.colors.primary} />
            ) : (
              <Icon name={statusIcon} size={24} color={statusIconColor} />
            )}
            <View style={styles.statusTextWrap}>
              <Text style={[styles.statusTitle, { color: theme.colors.onSurface }]}>
                {statusHeading}
              </Text>
              <Text style={[styles.statusSubtitle, { color: theme.colors.onSurfaceVariant }]}>
                {snap.linked
                  ? `Terakhir sinkron: ${formatLastSync(snap.lastSyncAt)}`
                  : 'Tautkan HP, TV, dan AniFlix Windows memakai kode 8 karakter tanpa membuat akun.'}
              </Text>
            </View>
          </View>

          {snap.status === 'error' && snap.errorMessage && (
            <View
              style={[
                styles.errorBanner,
                { backgroundColor: theme.colors.errorContainer },
              ]}>
              <Icon name="alert-outline" size={18} color={theme.colors.onErrorContainer} />
              <Text style={[styles.errorBannerText, { color: theme.colors.onErrorContainer }]}>
                {snap.errorMessage}
              </Text>
            </View>
          )}

          <View style={styles.actionGroup}>
            {!snap.linked ? (
              <>
                <Button
                  mode="contained"
                  icon="qrcode"
                  hasTVPreferredFocus={Platform.isTV}
                  contentStyle={styles.buttonContent}
                  style={styles.button}
                  onPress={openHostPairing}>
                  Tampilkan Kode Pairing
                </Button>
                <Button
                  mode="outlined"
                  icon="link-plus"
                  contentStyle={styles.buttonContent}
                  style={styles.button}
                  onPress={() => {
                    setJoinError(null);
                    setJoinVisible(true);
                  }}>
                  Masukkan Kode Pairing
                </Button>
              </>
            ) : (
              <>
                <Button
                  mode="contained"
                  icon={snap.status === 'error' ? 'refresh' : 'sync'}
                  loading={isSyncing}
                  disabled={isSyncing}
                  hasTVPreferredFocus={Platform.isTV}
                  contentStyle={styles.buttonContent}
                  style={styles.button}
                  onPress={handleManualSync}>
                  {snap.status === 'error' ? 'Coba Lagi' : 'Sinkronkan Sekarang'}
                </Button>
                <View style={styles.secondaryActionRow}>
                  <Button
                    mode="outlined"
                    icon="link-plus"
                    disabled={isSyncing}
                    contentStyle={styles.buttonContent}
                    style={[styles.button, styles.flexButton]}
                    onPress={openHostPairing}>
                    Tautkan Perangkat Baru
                  </Button>
                  <Button
                    mode="text"
                    icon="link-off"
                    textColor={theme.colors.error}
                    disabled={isSyncing}
                    contentStyle={styles.buttonContent}
                    style={styles.button}
                    onPress={() => setUnlinkVisible(true)}>
                    Putuskan Tautan
                  </Button>
                </View>
              </>
            )}
          </View>
        </Surface>

        {snap.linked && (
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.colors.onSurfaceVariant }]}>
              Otomatisasi
            </Text>
            <Surface
              elevation={0}
              style={[
                styles.listSurface,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.outlineVariant,
                },
              ]}>
              <List.Item
                title="Sinkronisasi otomatis"
                description="Cek perubahan saat aplikasi dibuka, selesai menonton atau membaca, dan beberapa detik setelah daftar diubah"
                descriptionNumberOfLines={3}
                titleStyle={{ color: theme.colors.onSurface }}
                descriptionStyle={{ color: theme.colors.onSurfaceVariant }}
                onPress={() => SyncService.updateAutoSync(!snap.autoSync)}
                right={() => (
                  <Switch
                    value={snap.autoSync}
                    onValueChange={val => {
                      SyncService.updateAutoSync(val).catch(() => {});
                    }}
                  />
                )}
              />
            </Surface>
          </View>
        )}

        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: theme.colors.onSurfaceVariant }]}>
            Kategori data yang disinkronkan
          </Text>
          <Surface
            elevation={0}
            style={[
              styles.listSurface,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.outlineVariant,
              },
            ]}>
            {SCOPE_ITEMS.map((item, idx) => {
              const enabled = snap.scopes[item.key];
              return (
                <View key={item.key}>
                  <List.Item
                    title={item.title}
                    description={item.description}
                    descriptionNumberOfLines={2}
                    titleStyle={{ color: theme.colors.onSurface }}
                    descriptionStyle={{ color: theme.colors.onSurfaceVariant }}
                    disabled={!snap.linked}
                    onPress={() => {
                      if (!snap.linked) return;
                      SyncService.updateScopes({ [item.key]: !enabled }).catch(() => {});
                    }}
                    right={() => (
                      <Switch
                        disabled={!snap.linked}
                        value={enabled}
                        onValueChange={val => {
                          SyncService.updateScopes({ [item.key]: val }).catch(() => {});
                        }}
                      />
                    )}
                  />
                  {idx < SCOPE_ITEMS.length - 1 && <Divider />}
                </View>
              );
            })}
          </Surface>
          {!snap.linked && (
            <Text style={[styles.helperText, { color: theme.colors.onSurfaceVariant }]}>
              Pengaturan kategori dapat diubah setelah perangkat tertaut.
            </Text>
          )}
        </View>

        <View style={styles.noteBox}>
          <Icon name="shield-lock-outline" size={18} color={theme.colors.onSurfaceVariant} />
          <Text style={[styles.noteText, { color: theme.colors.onSurfaceVariant }]}>
            Data dienkripsi di perangkat sebelum dikirim ke server VortexBridge. Kode pairing berlaku 5 menit dan hanya dapat dipakai satu kali. Ruang sinkronisasi yang tidak aktif lebih dari 30 hari dibersihkan server dan dibuat ulang otomatis saat perangkat aktif lagi.
          </Text>
        </View>
      </ScrollView>

      <Portal>
        <Modal
          visible={hostLoading || Boolean(hostSession) || Boolean(hostError)}
          onDismiss={closeHostModal}
          contentContainerStyle={[styles.modalCard, { backgroundColor: theme.colors.surface }]}>
          <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight>
            <Text style={[styles.modalTitle, { color: theme.colors.onSurface }]}>
              Kode Pairing Perangkat
            </Text>
            {hostLoading ? (
              <View style={styles.centeredBlock}>
                <ActivityIndicator size={28} color={theme.colors.primary} />
                <Text style={[styles.modalBody, { color: theme.colors.onSurfaceVariant }]}>
                  Menyiapkan kode pairing...
                </Text>
              </View>
            ) : hostError ? (
              <View style={styles.centeredBlock}>
                <Icon name="alert-circle-outline" size={28} color={theme.colors.error} />
                <Text style={[styles.modalBody, { color: theme.colors.onSurface }]}>
                  {hostError}
                </Text>
                <View style={styles.modalActions}>
                  <Button onPress={closeHostModal}>Tutup</Button>
                  <Button mode="contained" hasTVPreferredFocus={Platform.isTV} onPress={openHostPairing}>
                    Buat Kode Baru
                  </Button>
                </View>
              </View>
            ) : hostSession ? (
              <View style={styles.centeredBlock}>
                <Text style={[styles.modalBody, { color: theme.colors.onSurfaceVariant }]}>
                  Masukkan kode ini di perangkat lain (HP atau AniFlix Windows).
                </Text>
                <View
                  style={[
                    styles.codeBox,
                    {
                      backgroundColor: theme.colors.surfaceVariant,
                      borderColor: theme.colors.outlineVariant,
                    },
                  ]}>
                  <Text
                    selectable
                    style={[styles.codeText, { color: theme.colors.onSurface }]}>
                    {hostSession.formattedCode}
                  </Text>
                </View>
                <Text style={[styles.countdownText, { color: hostExpired ? theme.colors.error : theme.colors.onSurfaceVariant }]}>
                  {hostExpired
                    ? 'Kode kedaluwarsa'
                    : `Berlaku ${formatCountdown(hostSession.expiresAt, nowTick)}`}
                </Text>
                {!hostExpired && (
                  <View style={styles.waitingRow}>
                    <ActivityIndicator size={16} color={theme.colors.primary} />
                    <Text style={[styles.waitingText, { color: theme.colors.onSurfaceVariant }]}>
                      {hostStatusText}
                    </Text>
                  </View>
                )}
                <View style={styles.modalActions}>
                  <Button onPress={closeHostModal}>Tutup</Button>
                  {hostExpired && (
                    <Button mode="contained" hasTVPreferredFocus={Platform.isTV} onPress={openHostPairing}>
                      Buat Kode Baru
                    </Button>
                  )}
                </View>
              </View>
            ) : null}
          </TVFocusGuideView>
        </Modal>

        <Modal
          visible={joinVisible}
          onDismiss={() => {
            if (!joinLoading) setJoinVisible(false);
          }}
          contentContainerStyle={[styles.modalCard, { backgroundColor: theme.colors.surface }]}>
          <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight>
            <Text style={[styles.modalTitle, { color: theme.colors.onSurface }]}>
              Masukkan Kode Pairing
            </Text>
            <Text style={[styles.modalBody, { color: theme.colors.onSurfaceVariant }]}>
              Buka Pengaturan Sinkronisasi di perangkat yang sudah ada, lalu ketik 8 karakter kode yang tampil.
            </Text>
            <Text style={[styles.inputLabel, { color: theme.colors.onSurface }]}>
              Kode Pairing
            </Text>
            <TextInput
              value={joinInput}
              onChangeText={val => {
                setJoinError(null);
                setJoinInput(formatPairingCode(val));
              }}
              placeholder="XXXX-XXXX"
              placeholderTextColor={theme.colors.onSurfaceVariant}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={9}
              editable={!joinLoading}
              accessibilityLabel="Kode Pairing 8 karakter"
              onSubmitEditing={handleSubmitJoin}
              style={[
                styles.codeInput,
                {
                  color: theme.colors.onSurface,
                  backgroundColor: theme.colors.surfaceVariant,
                  borderColor: joinError ? theme.colors.error : theme.colors.outline,
                },
              ]}
            />
            {joinError && (
              <Text style={[styles.fieldError, { color: theme.colors.error }]}>{joinError}</Text>
            )}
            <View style={styles.modalActions}>
              <Button disabled={joinLoading} onPress={() => setJoinVisible(false)}>
                Batal
              </Button>
              <Button
                mode="contained"
                loading={joinLoading}
                disabled={joinLoading}
                onPress={handleSubmitJoin}>
                Tautkan Perangkat
              </Button>
            </View>
          </TVFocusGuideView>
        </Modal>

        <Modal
          visible={Boolean(conflictPreview)}
          dismissable={false}
          contentContainerStyle={[styles.modalCard, { backgroundColor: theme.colors.surface }]}>
          {conflictPreview && (
            <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight>
              <Text style={[styles.modalTitle, { color: theme.colors.onSurface }]}>
                Pilih Data Awal
              </Text>
              <Text style={[styles.modalBody, { color: theme.colors.onSurfaceVariant }]}>
                Kedua perangkat sudah menyimpan data. Pilih cara menggabungkannya:
              </Text>
              <View
                style={[
                  styles.compareBox,
                  {
                    backgroundColor: theme.colors.surfaceVariant,
                    borderColor: theme.colors.outlineVariant,
                  },
                ]}>
                <Text style={[styles.compareText, { color: theme.colors.onSurface }]}>
                  {`Perangkat ini: ${conflictPreview.localCounts.historyCount} riwayat, ${conflictPreview.localCounts.watchLaterCount} tonton nanti`}
                </Text>
                <Text style={[styles.compareText, { color: theme.colors.onSurface }]}>
                  {`Ruang sync: ${conflictPreview.remoteCounts.historyCount} riwayat, ${conflictPreview.remoteCounts.watchLaterCount} tonton nanti`}
                </Text>
              </View>
              <View style={styles.conflictButtons}>
                <Button
                  mode="contained"
                  loading={conflictBusy}
                  disabled={conflictBusy}
                  hasTVPreferredFocus={Platform.isTV}
                  contentStyle={styles.buttonContent}
                  onPress={() => handleResolveConflict('merge')}>
                  Gabungkan Data (Disarankan)
                </Button>
                <Button
                  mode="outlined"
                  disabled={conflictBusy}
                  contentStyle={styles.buttonContent}
                  onPress={() => handleResolveConflict('use_remote')}>
                  Gunakan Data Ruang Sync
                </Button>
                <Button
                  mode="outlined"
                  disabled={conflictBusy}
                  contentStyle={styles.buttonContent}
                  onPress={() => handleResolveConflict('use_local')}>
                  Gunakan Data Perangkat Ini
                </Button>
              </View>
            </TVFocusGuideView>
          )}
        </Modal>

        <Modal
          visible={unlinkVisible}
          onDismiss={() => setUnlinkVisible(false)}
          contentContainerStyle={[styles.modalCard, { backgroundColor: theme.colors.surface }]}>
          <TVFocusGuideView trapFocusUp trapFocusDown trapFocusLeft trapFocusRight>
            <Text style={[styles.modalTitle, { color: theme.colors.onSurface }]}>
              Putuskan tautan perangkat ini?
            </Text>
            <Text style={[styles.modalBody, { color: theme.colors.onSurfaceVariant }]}>
              Riwayat dan daftar tonton nanti di perangkat ini tetap tersimpan. Perangkat ini tidak akan lagi menyinkronkan perubahan sampai ditautkan kembali.
            </Text>
            <View style={styles.modalActions}>
              <Button onPress={() => setUnlinkVisible(false)}>Batal</Button>
              <Button mode="contained" buttonColor={theme.colors.error} textColor={theme.colors.onError} onPress={handleConfirmUnlink}>
                Putuskan Tautan
              </Button>
            </View>
          </TVFocusGuideView>
        </Modal>
      </Portal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
    gap: 20,
  },
  statusCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 16,
    gap: 14,
  },
  statusHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  statusTextWrap: {
    flex: 1,
    gap: 4,
  },
  statusTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  statusSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  errorBanner: {
    borderRadius: 8,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  actionGroup: {
    gap: 10,
  },
  secondaryActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
  },
  button: {
    borderRadius: 8,
  },
  flexButton: {
    flexGrow: 1,
  },
  buttonContent: {
    minHeight: 44,
  },
  section: {
    gap: 8,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 4,
  },
  listSurface: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  helperText: {
    fontSize: 12,
    paddingHorizontal: 4,
  },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingHorizontal: 4,
  },
  noteText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
  },
  modalCard: {
    margin: 20,
    padding: 20,
    borderRadius: 12,
    maxWidth: 460,
    alignSelf: 'center',
    width: '90%',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 8,
  },
  modalBody: {
    fontSize: 13,
    lineHeight: 19,
  },
  centeredBlock: {
    alignItems: 'center',
    gap: 12,
    paddingTop: 6,
  },
  codeBox: {
    borderRadius: 8,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 22,
    marginVertical: 4,
  },
  codeText: {
    fontFamily: 'monospace',
    fontSize: Platform.isTV ? 34 : 28,
    fontWeight: '700',
    letterSpacing: 2,
    textAlign: 'center',
  },
  countdownText: {
    fontSize: 13,
    fontWeight: '600',
  },
  waitingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  waitingText: {
    fontSize: 12,
    flexShrink: 1,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 12,
    marginBottom: 6,
  },
  codeInput: {
    borderWidth: 1,
    borderRadius: 8,
    minHeight: 48,
    paddingHorizontal: 14,
    fontFamily: 'monospace',
    fontSize: 20,
    letterSpacing: 2,
    textAlign: 'center',
  },
  fieldError: {
    fontSize: 12,
    marginTop: 6,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 16,
    width: '100%',
  },
  compareBox: {
    borderRadius: 8,
    borderWidth: 1,
    padding: 12,
    gap: 4,
    marginVertical: 12,
  },
  compareText: {
    fontSize: 13,
    fontWeight: '600',
  },
  conflictButtons: {
    gap: 8,
  },
});

export default memo(SyncSettings);
