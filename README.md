# codex-usage

Mod Claude Code điều khiển nhiều tài khoản **Codex CLI** trên một máy Windows: xem hạn mức, giao việc chạy nền, theo dõi và dừng việc, ngay trong phiên Claude.

## Cần có

- Windows, Codex CLI (`codex.exe`, thử với 0.177.1).
- Mỗi tài khoản một thư mục `%USERPROFILE%\.codex-<tên>` đã đăng nhập (có `auth.json`). Mod tự quét mọi `.codex-*`, nên thêm tài khoản chỉ cần tạo thư mục mới và đăng nhập với `CODEX_HOME` trỏ vào đó.
- Git ở `C:\Program Files\Git\cmd\git.exe` nếu muốn tạo worktree.

## Dùng

- `/codex-usage`: hạn mức 5 giờ và hạn mức tuần của từng tài khoản, kèm hạn mức agy nếu có.
- Dải nổi phía trên ô nhập: % tuần từng tài khoản (vàng từ 75%, đỏ từ 90%), số việc đang chạy, nút Pane và Làm mới. Bấm vào một tài khoản (▸) để xem chi tiết riêng: hạn mức 5 giờ và tuần, giờ reset, lúc cập nhật, các việc đang chạy của tài khoản đó; bấm lần nữa để thu gọn. Nếu có agy thì thêm nút `agy`: % cao nhất trong các nhóm model; bấm vào để xem từng nhóm (5 giờ, tuần, giờ reset).
- `/codex`: mở pane Codex (thanh %, việc đang chạy, nút Dừng, việc gần đây).
- Dòng trạng thái: `Codex 37% · 50% · 66%` (hạn mức tuần), thêm `| agy 37%` nếu có agy. Có thông báo khi một tài khoản vượt 90% tuần hoặc chạm hạn mức, và khi một việc kết thúc.
- Tool cho model:
  - `codex_usage`: hạn mức từng tài khoản và của agy (JSON `{ codex, agy }`).
  - `codex_dispatch({ prompt, cwd, account?, worktree?, base?, model? })`: chạy `codex exec` nền, trả `jobId`. Không chỉ định `account` thì chọn tài khoản có % tuần thấp nhất chưa chạm hạn mức. Nếu `cwd` là repo git, tạo worktree `<repo>-codex\<jobId>` nhánh `codex/<jobId>` (tắt bằng `worktree: false`).
  - `codex_jobs`, `codex_result({ jobId })`, `codex_stop({ jobId })`.

## Cách hoạt động

- Hạn mức đọc từ dòng `rate_limits` cuối cùng trong `rollout-*.jsonl` mới nhất của mỗi tài khoản: đó là số của **lần chạy cuối**, không hỏi server.
- Mỗi việc có thư mục `%USERPROFILE%\.codex-jobs\<jobId>\` (job.json, prompt.txt, run.cmd, log.txt, result.md, exit.txt). Việc được khởi chạy qua WMI nên vẫn chạy khi mod nạp lại hoặc phiên Claude kết thúc.
- Codex chạy với `-s workspace-write -c approval_policy=never -c windows.sandbox=unelevated -c sandbox_workspace_write.network_access=true`: thiếu `windows.sandbox` thì Codex tự hạ xuống read-only trên Windows.
- Trong sandbox `unelevated`, `File.Replace` bị chặn: test nào dùng nó sẽ lỗi giả khi Codex chạy; hãy chạy lại ngoài sandbox.

## Hạn mức Antigravity CLI (agy)

- Mod chạy `agy usage --json` (có từ agy 1.5.22): lệnh này chỉ đọc hạn mức, không mở phiên agy và không đụng tới đăng nhập của agy. Mod không bao giờ gọi `agy -p`.
- Tìm agy ở `~/.local/bin/agy` rồi trong PATH (Linux: `command -v agy`, nên chạy cả trên máy không có `which`; Windows: `where agy`). Không có agy, chưa đăng nhập, hoặc đăng nhập bằng Gemini API key (lệnh không hỗ trợ) thì mod bỏ qua, không báo lỗi.
- Lệnh này hỏi server của Google, nên mod chỉ chạy nó 5 phút một lần, ngoài nền; `/codex-usage`, tool `codex_usage` và nút Làm mới thì đọc ngay. Lần đọc lỗi giữ số cũ, kèm giờ đọc.
- Tài liệu chưa công bố tên trường JSON, nên mod dò theo nhiều tên hay gặp (nhóm model, cửa sổ 5 giờ/tuần, % hoặc số còn lại, giờ reset; giờ reset là một mốc thời gian, hoặc số giây còn lại nếu agy ghi một số nhỏ). Số hiện ra là **% đã dùng**, cho khớp với Codex. Nếu dải nổi không hiện agy dù `agy usage --json` có ra số, gửi kết quả lệnh đó để sửa bộ đọc.

## Thay đổi

- 0.6.1: giờ reset agy ghi bằng số giây còn lại không còn bị hiểu thành năm 1970; tìm agy trên Linux bằng `command -v` thay cho `which`.
- 0.6.0: hiện hạn mức agy trên dải nổi, dòng trạng thái, pane, `/codex-usage` và tool `codex_usage`.

## Trên iPhone (phiên cloud)

Phiên cloud của Claude Code chạy trên Linux. Ở đó mod chỉ dùng được phần **xem hạn mức**: `/codex-usage`, dải nổi, dòng trạng thái và tool `codex_usage`, gồm cả agy nếu môi trường cloud đã cài và đăng nhập agy. Mod đọc các thư mục `~/.codex-<tên>` mà Codex CLI đã đăng nhập (`CODEX_HOME=~/.codex-1 codex login --device-auth`). Phần giao việc (`codex_dispatch`, `codex_stop`) chỉ chạy trên Windows; trên cloud, hãy bảo Claude chạy `CODEX_HOME=~/.codex-N codex exec ...`.

Repo này đã có sẵn `.claude/settings.json`, nên phiên cloud mở repo này sẽ nạp mod. Muốn dùng trong repo khác, thêm vào `.claude/settings.json` của repo đó:

```json
{
  "extraKnownMarketplaces": {
    "usage-codex": { "source": { "source": "github", "repo": "nikvn2105/Usage-Codex" } }
  },
  "enabledPlugins": { "codex-usage@usage-codex": true }
}
```

Máy cloud dùng giờ UTC: đặt biến môi trường `TZ=Asia/Ho_Chi_Minh` trong cài đặt môi trường cloud để giờ reset hiện đúng.

## Cài

Trong một phiên terminal:

```
/plugin install codex-usage --marketplace nikvn2105/Usage-Codex
```

Từ shell:

```
claude plugin install codex-usage --marketplace nikvn2105/Usage-Codex
```

Trong ứng dụng desktop: bấm + cạnh ô nhập, chọn Plugins, Add marketplace với `nikvn2105/Usage-Codex`, rồi Add plugin.
