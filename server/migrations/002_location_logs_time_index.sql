-- 依時間清除舊定位紀錄用。BRIN 索引很小，適合只會往後新增、依時間排列的資料
CREATE INDEX IF NOT EXISTS location_logs_recorded_brin ON location_logs USING brin (recorded_at);
