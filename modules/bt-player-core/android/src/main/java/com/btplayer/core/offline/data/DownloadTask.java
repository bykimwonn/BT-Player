package com.btplayer.core.offline.data;

import androidx.annotation.NonNull;
import androidx.room.ColumnInfo;
import androidx.room.Entity;
import androidx.room.Index;
import androidx.room.PrimaryKey;

/**
 * Durable offline-media row. The YouTube video_id column is the stable unique
 * media key for compatibility with BT Player's existing rolling-vault data.
 */
@Entity(
    tableName = "rolling_feed_pool",
    indices = {
        @Index(name = "idx_pool_media_key", value = {"video_id"}, unique = true),
        @Index(name = "idx_pool_status", value = {"status"}),
        @Index(name = "idx_pool_feed", value = {"feed_index"})
    }
)
public class DownloadTask {
    @PrimaryKey
    @NonNull
    @ColumnInfo(name = "video_id")
    public String mediaKey = "";

    @ColumnInfo(name = "feed_index") public int feedIndex;
    @NonNull @ColumnInfo(name = "title", defaultValue = "''") public String title = "";
    @NonNull @ColumnInfo(name = "creator", defaultValue = "''") public String creator = "";
    @NonNull @ColumnInfo(name = "topic_tag", defaultValue = "'For You'") public String topic = "For You";
    @ColumnInfo(name = "duration_ms", defaultValue = "0") public long durationMs;
    @NonNull @ColumnInfo(name = "stream_url") public String url = "";
    @ColumnInfo(name = "local_file_path") public String filePath;
    @ColumnInfo(name = "file_size_bytes", defaultValue = "0") public long fileSizeBytes;
    @ColumnInfo(name = "progress", defaultValue = "0") public int progress;
    @NonNull @ColumnInfo(name = "status", defaultValue = "'QUEUED'") public String status = "QUEUED";
    @ColumnInfo(name = "watched_at_index") public Integer watchedAtIndex;
    @ColumnInfo(name = "is_pinned", defaultValue = "0") public boolean pinned;
    @ColumnInfo(name = "attempts", defaultValue = "0") public int attempts;
    @ColumnInfo(name = "created_at", defaultValue = "0") public long createdAt;
    @ColumnInfo(name = "error") public String error;

    public DownloadTask() {}
}
