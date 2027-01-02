export function createOverlayStack() {
  const stack = [];
  return {
    push(id, close) {
      if (!id || typeof close !== "function") return;
      const at = stack.findIndex((item) => item.id === id);
      if (at >= 0) stack.splice(at, 1);
      stack.push({ id, close });
    },
    remove(id) {
      const at = stack.findIndex((item) => item.id === id);
      if (at >= 0) stack.splice(at, 1);
    },
    closeTop() {
      const top = stack.pop();
      if (!top) return "";
      top.close();
      return top.id;
    },
    has(id) {
      return stack.some((item) => item.id === id);
    },
    top() {
      return stack[stack.length - 1]?.id || "";
    },
    clear() {
      stack.length = 0;
    },
  };
}

export const overlayStack = createOverlayStack();
