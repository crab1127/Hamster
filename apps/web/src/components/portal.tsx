import { createPortal } from "react-dom";

export const Portal = ({
  children,
  el,
}: {
  children: React.ReactNode;
  el: HTMLElement;
}) => {
  return createPortal(children, el);
};
