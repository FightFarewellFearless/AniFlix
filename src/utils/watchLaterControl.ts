import watchLaterJSON from '@/types/watchLaterJSON';
import { DatabaseManager } from './DatabaseManager';
import { SyncService } from './sync/syncService';

function controlWatchLater(action: 'add', data: watchLaterJSON): void;
function controlWatchLater(action: 'delete', index: number): void;
function controlWatchLater(action: 'add' | 'delete', data: watchLaterJSON | number) {
  if (action === 'add') {
    const watchLater: watchLaterJSON[] = JSON.parse(DatabaseManager.getSync('watchLater')!);
    const item = data as watchLaterJSON;
    watchLater.splice(0, 0, item);
    DatabaseManager.set('watchLater', JSON.stringify(watchLater));
    SyncService.recordWatchLaterUpsert(item);
  } else if (action === 'delete') {
    const watchLater: watchLaterJSON[] = JSON.parse(DatabaseManager.getSync('watchLater')!);
    const idx = data as number;
    const removed = watchLater[idx];
    watchLater.splice(idx, 1);
    DatabaseManager.set('watchLater', JSON.stringify(watchLater));
    if (removed) {
      SyncService.recordWatchLaterDeletion(removed);
    }
  }
}

export default controlWatchLater;
