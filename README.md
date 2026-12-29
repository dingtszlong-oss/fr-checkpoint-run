# FR Checkpoint Run 網站試行版

公開網站：https://dingtszlong-oss.github.io/fr-checkpoint-run/

功能：電話號碼加密碼登記、主辦者建立活動、地圖點按加入檢查點、邀請碼申請與批准、掃 QR Code／備用碼時取得一次 GPS、超過 100 米待審核、主辦者審核、確認開始／延長／結束、排名、全部或分開下載 QR Code PDF、緊急求助與安全退出。

後台：Supabase Free。前端只使用 publishable key，資料由 RLS 保護。不要把 service_role key、資料庫密碼或私人 API Key 放進此 repo。

真機測試仍需在 iPhone Safari 與 Android Chrome 驗證相機、GPS、網絡中斷和耗電。
