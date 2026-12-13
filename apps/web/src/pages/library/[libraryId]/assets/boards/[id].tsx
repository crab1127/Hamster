import { useParams } from "react-router-dom";
import { BoardView } from "../_/BoardView";

/** `/library/:id/assets/boards/:id` —— 画布（画布为主、列表为辅）。 */
export default function AssetsBoardPage() {
  const { id } = useParams<{ id: string }>();
  if (!id) {
    return null;
  }
  return <BoardView boardId={id} />;
}
