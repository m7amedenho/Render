// حالة البرنامج المشتركة بين الشاشات.
export const ctx = {
  user: null,
  settings: {},
  page: null, // {save, view, print, exportExcel, undo, redo, scan, dirty}
  setPage: () => {},
  refreshToolbar: () => {},
  go: (hash) => { location.hash = hash; },
  canSeeCost() { return this.user && this.user.role !== 'sales'; },
  isAdmin() { return this.user && this.user.role === 'admin'; },
  cur() { return this.settings.currency || 'ج.م'; },
};
