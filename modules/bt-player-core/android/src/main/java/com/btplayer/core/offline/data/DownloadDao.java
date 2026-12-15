package com.btplayer.core.offline.data;

import androidx.room.Dao;
import androidx.room.Insert;
import androidx.room.OnConflictStrategy;
import androidx.room.Query;

import java.util.List;

@Dao
public interface DownloadDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    long insert(DownloadTask task);

    @Query("SELECT * FROM rolling_feed_pool WHERE status = 'QUEUED' AND attempts < :maxAttempts ORDER BY feed_index ASC LIMIT 1")
    DownloadTask nextTask(int maxAttempts);

    @Query("UPDATE rolling_feed_pool SET status = 'DOWNLOADING', error = NULL WHERE video_id = :mediaKey AND status = 'QUEUED' AND attempts < :maxAttempts")
    int claim(String mediaKey, int maxAttempts);

    @Query("UPDATE rolling_feed_pool SET status = :status, error = :error WHERE video_id = :mediaKey")
    int updateStatus(String mediaKey, String status, String error);

    @Query("UPDATE rolling_feed_pool SET status = :status, error = :error, attempts = :attempts WHERE video_id = :mediaKey")
    int updateAttempt(String mediaKey, String status, String error, int attempts);

    @Query("UPDATE rolling_feed_pool SET progress = :progress WHERE video_id = :mediaKey")
    int updateProgress(String mediaKey, int progress);

    @Query("SELECT COUNT(*) FROM rolling_feed_pool WHERE status = 'UNWATCHED_READY'")
    int readyCount();

    @Query("SELECT COUNT(*) FROM rolling_feed_pool WHERE status = 'QUEUED' AND attempts < :maxAttempts")
    int queuedCount(int maxAttempts);

    @Query("SELECT COUNT(*) FROM rolling_feed_pool WHERE status = 'FAILED'")
    int failedCount();

    @Query("SELECT COUNT(*) FROM rolling_feed_pool WHERE status = 'DOWNLOADING'")
    int downloadingCount();

    @Query("SELECT * FROM rolling_feed_pool ORDER BY feed_index ASC")
    List<DownloadTask> allDownloads();

    @Query("UPDATE rolling_feed_pool SET status = 'QUEUED', error = 'Recovered after app interruption' WHERE status = 'DOWNLOADING'")
    int recoverInterruptedDownloads();
}
