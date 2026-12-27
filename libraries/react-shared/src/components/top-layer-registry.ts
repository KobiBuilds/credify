const modalDialogStack: HTMLDialogElement[] = [];
const listeners = new Set<() => void>();

function isOpenConnectedDialog(dialog: HTMLDialogElement): boolean {
  return dialog.isConnected && dialog.open;
}

export function isRawModalDialog(dialog: HTMLDialogElement): boolean {
  if (!isOpenConnectedDialog(dialog)) {
    return false;
  }
  if (typeof dialog.showModal !== "function") {
    return true;
  }
  try {
    return dialog.matches(":modal");
  } catch {
    return true;
  }
}

function pruneInactiveDialogs(): boolean {
  let changed = false;
  for (let i = modalDialogStack.length - 1; i >= 0; i -= 1) {
    const candidate = modalDialogStack[i];
    if (!candidate || !isOpenConnectedDialog(candidate)) {
      modalDialogStack.splice(i, 1);
      changed = true;
    }
  }
  return changed;
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function registerActiveModalDialog(dialog: HTMLDialogElement | null): void {
  if (!dialog || !isOpenConnectedDialog(dialog)) {
    return;
  }
  const existingIndex = modalDialogStack.indexOf(dialog);
  if (existingIndex !== -1 && existingIndex === modalDialogStack.length - 1) {
    if (pruneInactiveDialogs()) {
      notifyListeners();
    }
    return;
  }
  if (existingIndex !== -1) {
    modalDialogStack.splice(existingIndex, 1);
  }
  pruneInactiveDialogs();
  modalDialogStack.push(dialog);
  notifyListeners();
}

export function unregisterActiveModalDialog(dialog: HTMLDialogElement | null): void {
  const existingIndex = dialog ? modalDialogStack.indexOf(dialog) : -1;
  if (existingIndex !== -1) {
    modalDialogStack.splice(existingIndex, 1);
  }
  const pruned = pruneInactiveDialogs();
  if (existingIndex !== -1 || pruned) {
    notifyListeners();
  }
}

export function getTopmostActiveModalDialog(): HTMLDialogElement | null {
  pruneInactiveDialogs();
  if (modalDialogStack.length > 0) {
    return modalDialogStack[modalDialogStack.length - 1] ?? null;
  }
  if (typeof document === "undefined") {
    return null;
  }
  const openDialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  for (let i = openDialogs.length - 1; i >= 0; i -= 1) {
    const candidate = openDialogs[i];
    if (candidate && isRawModalDialog(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function subscribeActiveModalDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
