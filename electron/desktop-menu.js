/** Build the application menus from the active renderer language. */
export function desktopMenuTemplate(copy, sendAction, platform) {
  const action = (id) => () => sendAction(id);
  const file = [
    { label: copy.newChat, accelerator: "CmdOrCtrl+N", click: action("newChat") },
    { label: copy.openWorkspace, click: action("openWorkspace") },
    { type: "separator" },
    { label: copy.close, role: "close" },
  ];
  const edit = [
    { label: copy.undo, role: "undo" }, { label: copy.redo, role: "redo" },
    { type: "separator" },
    { label: copy.cut, role: "cut" }, { label: copy.copy, role: "copy" },
    { label: copy.paste, role: "paste" }, { label: copy.selectAll, role: "selectAll" },
  ];
  const view = [
    { label: copy.sidebar, click: action("sidebar") },
    { label: copy.workspace, click: action("workspace") },
    { label: copy.terminal, click: action("terminal") },
    { type: "separator" },
    { label: copy.fullscreen, role: "togglefullscreen" },
  ];
  const windowItems = [
    { label: copy.minimize, role: "minimize" },
    { label: copy.maximize, click: action("maximize") },
    { label: copy.close, role: "close" },
  ];
  const menus = [
    { id: "file", label: copy.file, submenu: file },
    { id: "edit", label: copy.edit, submenu: edit },
    { id: "view", label: copy.view, submenu: view },
    { id: "window", label: copy.window, submenu: windowItems },
  ];
  if (platform === "darwin") menus.unshift({
    label: "Inno Agent", submenu: [
      { label: copy.about, role: "about" }, { type: "separator" },
      { label: copy.hide, role: "hide" }, { label: copy.hideOthers, role: "hideOthers" },
      { label: copy.showAll, role: "unhide" }, { type: "separator" },
      { label: copy.quit, role: "quit" },
    ],
  });
  return menus;
}
