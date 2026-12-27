import { useParams } from "react-router-dom";
import { BoardView } from "../_/BoardView";

/** `/library/:id/assets/boards/:id` —— 画布（画布为主、列表为辅）。 */
export default function AssetsBoardPage() {
  const { id } = useParams<{ id: string }>();
  if (!id) {
    return null;
  }
  // 按画布 id 重挂，切换画布时清空撤销栈、视口与选中态。
  return <BoardView key={id} boardId={id} />;
}
