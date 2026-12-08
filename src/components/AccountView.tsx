import { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { UserProfile } from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface AccountViewProps {
  user: UserProfile;
  onProfileUpdated: (user: UserProfile) => void;
  onAccountDeleted: () => void;
}

export function AccountView({ user, onProfileUpdated, onAccountDeleted }: AccountViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.updateAccountProfile(displayName);
      onProfileUpdated(res.user);
      setNotice('Profile display name updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update profile.');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleExport() {
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const data = await api.exportAccountData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `one-account-export-${user.id.slice(0, 8)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice('Exported account profile, personal documents, and non-secret metadata as JSON.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to export account data.');
    } finally {
      setExporting(false);
    }
  }

  async function confirmDeleteAccount() {
    setDeleting(true);
    setError(null);
    try {
      await api.deleteAccount(deletePassword);
      setDeletePassword('');
      setConfirmOpen(false);
      onAccountDeleted();
    } catch (err) {
      setConfirmOpen(false);
      setError(err instanceof ApiError ? err.message : 'Could not delete account.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Account Settings</h1>
        <p className="mt-1 text-sm text-slate-600">
          Manage your identity profile, request data corrections or JSON exports, or permanently
          delete your account.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {notice}
        </div>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <h2 className="text-base font-semibold text-slate-900">Profile Identity &amp; Correction</h2>
        <dl className="grid gap-4 sm:grid-cols-3 text-sm">
          <div>
            <dt className="text-xs font-medium text-slate-500">Display Name</dt>
            <dd className="mt-1 font-medium text-slate-900">{user.displayName}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Account Email</dt>
            <dd className="mt-1 font-mono text-xs text-slate-800">{user.email}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Account ID</dt>
            <dd className="mt-1 font-mono text-xs tabular-nums text-slate-600">{user.id}</dd>
          </div>
        </dl>
        <form onSubmit={handleSaveProfile} className="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
          <div className="min-w-[220px] flex-1 max-w-sm">
            <label htmlFor="account-display-name" className="block text-xs font-medium text-slate-700">
              Update Display Name
            </label>
            <input
              id="account-display-name"
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={savingProfile || displayName.trim() === user.displayName}
            className="min-h-[40px] rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {savingProfile ? 'Saving...' : 'Save Profile'}
          </button>
        </form>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Export Personal Data</h2>
          <p className="mt-1 text-sm text-slate-600">
            Download your profile, workspace memberships, personal documents, recent audit history,
            and masked credential metadata. Plaintext secrets are never included in exports.
          </p>
        </div>
        <button
          type="button"
          onClick={handleExport}
          disabled={exporting}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span>{exporting ? 'Preparing...' : 'Download JSON Export'}</span>
        </button>
      </section>

      <section className="rounded-xl border border-red-200 bg-white p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-red-700">Delete Account</h2>
          <p className="mt-1 text-sm text-slate-600">
            Permanently deletes your user record, sessions, personal workspaces, and owned
            credentials. Organizations with other active members must be transferred first.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1 max-w-sm">
            <label htmlFor="delete-account-password" className="block text-xs font-medium text-slate-700">
              Confirm Current Password
            </label>
            <input
              id="delete-account-password"
              type="password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Enter password to enable deletion"
              className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
            />
          </div>
          <button
            type="button"
            disabled={!deletePassword}
            onClick={() => setConfirmOpen(true)}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Delete Account</span>
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={confirmOpen}
        title="Permanently Delete Your MARCO-POLIT Account?"
        description="This action cannot be undone. All personal workspaces, sessions, and encrypted credentials owned by your account will be permanently destroyed."
        confirmLabel="Yes, Delete Account"
        busy={deleting}
        onConfirm={confirmDeleteAccount}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
