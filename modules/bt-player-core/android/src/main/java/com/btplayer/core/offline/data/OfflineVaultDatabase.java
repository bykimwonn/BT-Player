package com.btplayer.core.offline.data;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.room.Database;
import androidx.room.Room;
import androidx.room.RoomDatabase;
import androidx.room.migration.Migration;
import androidx.sqlite.db.SupportSQLiteDatabase;

/** Room owns the existing rolling_feed_pool database and schema lifecycle. */
@Database(entities = {DownloadTask.class}, version = 2, exportSchema = false)
public abstract class OfflineVaultDatabase extends RoomDatabase {
    private static volatile OfflineVaultDatabase INSTANCE;

    public abstract DownloadDao downloadDao();

    /**
     * Version 1 was the original SQLiteOpenHelper schema. Keep all rows/files
     * intact while adding download diagnostics and byte-transfer progress.
     */
    public static final Migration MIGRATION_1_2 = new Migration(1, 2) {
        @Override
        public void migrate(@NonNull SupportSQLiteDatabase database) {
            database.execSQL("ALTER TABLE rolling_feed_pool ADD COLUMN progress INTEGER NOT NULL DEFAULT 0");
            database.execSQL("ALTER TABLE rolling_feed_pool ADD COLUMN error TEXT");
            database.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS idx_pool_media_key ON rolling_feed_pool(video_id)");
            database.execSQL("UPDATE rolling_feed_pool SET status = 'FAILED', error = 'Previous download attempts were exhausted' WHERE status = 'QUEUED' AND attempts >= 3");
        }
    };

    public static OfflineVaultDatabase get(@NonNull Context context) {
        OfflineVaultDatabase result = INSTANCE;
        if (result == null) {
            synchronized (OfflineVaultDatabase.class) {
                result = INSTANCE;
                if (result == null) {
                    result = Room.databaseBuilder(
                            context.getApplicationContext(),
                            OfflineVaultDatabase.class,
                            "rolling_feed_pool.db"
                    ).addMigrations(MIGRATION_1_2).build();
                    INSTANCE = result;
                }
            }
        }
        return result;
    }
}
