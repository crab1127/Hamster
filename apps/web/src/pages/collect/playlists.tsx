import { WatchPanel } from "./_/WatchPanel";

/** `/collect/playlists` —— 播放列表订阅：监听播放列表，有新内容自动下载。 */
export default function CollectPlaylistsPage() {
  return <WatchPanel kind="playlist" />;
}
