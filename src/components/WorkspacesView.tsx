import { useEffect, useState, type FormEvent } from 'react';
import { Check, Plus, Trash2, UserPlus } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type {
  UserProfile,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceRole,
  WorkspaceSummary,
  WorkspaceType,
  WorkspaceUseCase,
} from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface WorkspacesViewProps {
  user: UserProfile;
  activeWorkspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
  onWorkspacesUpdated: (workspaces: WorkspaceSummary[], activeWorkspace?: WorkspaceSummary) => void;
}

const USE_CASES: Array<{ value: WorkspaceUseCase; label: string }> = [
  { value: 'individual', label: 'Individual' },
  { value: 'developer', label: 'Developer' },
  { value: 'designer', label: 'Designer' },
  { value: 'creator', label: 'Creator & Editor' },
  { value: 'manager', label: 'Manager' },
  { value: 'freelancer', label: 'Freelancer' },
  { value: 'business', label: 'Business' },
  { value: 'enterprise', label: 'Enterprise' },
];

const INVITE_ROLES: Array<{ value: WorkspaceRole; label: string }> = [
  { value: 'org_admin', label: 'Organization Admin' },
  { value: 'billing_admin', label: 'Billing Admin' },
  { value: 'developer', label: 'Developer' },
  { value: 'member', label: 'Member' },
  { value: 'viewer', label: 'Read-only Viewer' },
];

export function WorkspacesView({
  user,
  activeWorkspace,
  workspaces,
  onWorkspacesUpdated,
}: WorkspacesViewProps) {
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitation[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create workspace form state
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<WorkspaceType>('organization');
  const [newUseCase, setNewUseCase] = useState<WorkspaceUseCase>('developer');
  const [creating, setCreating] = useState(false);

  // Invite member form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>('developer');
  const [inviting, setInviting] = useState(false);
  const [latestInviteCode, setLatestInviteCode] = useState<string | null>(null);

  // Accept invitation code
  const [acceptCode, setAcceptCode] = useState('');
  const [accepting, setAccepting] = useState(false);

  // Member removal confirmation
  const [memberToRemove, setMemberToRemove] = useState<WorkspaceMember | null>(null);
  const [removing, setRemoving] = useState(false);

  const canManageMembers =
    activeWorkspace.workspaceType === 'organization' &&
    (activeWorkspace.role === 'workspace_owner' || activeWorkspace.role === 'org_admin');

  async function refreshWorkspaceDetails(workspaceId: string) {
    setLoadingMembers(true);
    try {
      const [mRes, iRes] = await Promise.all([
        api.getMembers(workspaceId),
        api.getInvitations(workspaceId),
      ]);
      setMembers(mRes.members);
      setInvitations(iRes.invitations);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load workspace members.');
    } finally {
      setLoadingMembers(false);
    }
  }

  useEffect(() => {
    refreshWorkspaceDetails(activeWorkspace.id);
  }, [activeWorkspace.id]);

  async function handleCreateWorkspace(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreating(true);
    try {
      const res = await api.createWorkspace({
        name: newName,
        workspaceType: newType,
        useCase: newUseCase,
      });
      setNewName('');
      setNotice(`Created "${res.workspace.name}" and switched active context.`);
      onWorkspacesUpdated(res.workspaces, res.workspace);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create workspace.');
    } finally {
      setCreating(false);
    }
  }

  async function handleSwitchWorkspace(workspaceId: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await api.switchWorkspace(workspaceId);
      onWorkspacesUpdated(res.workspaces, res.activeWorkspace);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not switch workspace.');
    }
  }

  async function handleInviteMember(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLatestInviteCode(null);
    setInviting(true);
    try {
      const res = await api.createInvitation(activeWorkspace.id, {
        email: inviteEmail,
        role: inviteRole,
      });
      setInviteEmail('');
      setLatestInviteCode(res.inviteCode);
      setNotice(`Invitation created for ${res.invitation.invitedEmail}.`);
      await refreshWorkspaceDetails(activeWorkspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create invitation.');
    } finally {
      setInviting(false);
    }
  }

  async function handleAcceptInvite(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setAccepting(true);
    try {
      const res = await api.acceptInvitation(acceptCode);
      setAcceptCode('');
      setNotice(`Joined workspace "${res.activeWorkspace.name}".`);
      onWorkspacesUpdated(res.workspaces, res.activeWorkspace);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not accept invitation.');
    } finally {
      setAccepting(false);
    }
  }

  async function handleRoleChange(memberId: string, role: WorkspaceRole) {
    setError(null);
    try {
      await api.updateMemberRole(activeWorkspace.id, memberId, role);
      setNotice('Member role updated.');
      await refreshWorkspaceDetails(activeWorkspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update role.');
    }
  }

  async function confirmRemoveMember() {
    if (!memberToRemove) return;
    setRemoving(true);
    setError(null);
    try {
      await api.removeMember(activeWorkspace.id, memberToRemove.id);
      setNotice(`Removed ${memberToRemove.displayName} from ${activeWorkspace.name}.`);
      setMemberToRemove(null);
      await refreshWorkspaceDetails(activeWorkspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove member.');
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">My Workspaces</h1>
        <p className="mt-1 text-sm text-slate-600">
          Switch between your personal environment and organization tenants, or manage team
          membership and roles.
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

      <div className="grid gap-8 lg:grid-cols-12">
        <section className="lg:col-span-7 space-y-4" aria-labelledby="workspace-list-heading">
          <h2 id="workspace-list-heading" className="text-base font-semibold text-slate-900">
            Your Workspaces ({workspaces.length})
          </h2>

          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
            {workspaces.map((ws) => {
              const isActive = ws.id === activeWorkspace.id;
              return (
                <div
                  key={ws.id}
                  className="flex flex-wrap items-center justify-between gap-4 p-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-sm font-semibold text-slate-900">{ws.name}</h3>
                      {isActive && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-600">
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          Active
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      <span className="capitalize">{ws.workspaceType}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="capitalize">{ws.useCase}</span>
                      <span aria-hidden="true"> · </span>
                      <span>Role: {ws.role.replace('_', ' ')}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="tabular-nums">{ws.memberCount} member(s)</span>
                    </p>
                  </div>

                  {!isActive && (
                    <button
                      type="button"
                      onClick={() => handleSwitchWorkspace(ws.id)}
                      className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap shrink-0"
                    >
                      Switch to {ws.name}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">Join via Invitation Code</h2>
            <p className="mt-1 text-xs text-slate-500">
              Invitation tokens are bound to your verified email address ({user.email}).
            </p>
            <form onSubmit={handleAcceptInvite} className="mt-4 flex flex-wrap gap-3">
              <label htmlFor="accept-invite-code" className="sr-only">
                Invitation code
              </label>
              <input
                id="accept-invite-code"
                type="text"
                required
                value={acceptCode}
                onChange={(e) => setAcceptCode(e.target.value)}
                placeholder="Paste invitation token"
                className="min-w-[220px] flex-1 min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
              <button
                type="submit"
                disabled={accepting}
                className="min-h-[40px] rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {accepting ? 'Joining...' : 'Accept Invitation'}
              </button>
            </form>
          </div>
        </section>

        <section className="lg:col-span-5" aria-labelledby="create-workspace-heading">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 id="create-workspace-heading" className="text-base font-semibold text-slate-900">
              Create New Workspace
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Separate isolated tenants for personal workflows or multi-member organizations.
            </p>

            <form onSubmit={handleCreateWorkspace} className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="new-ws-name"
                  className="block text-sm font-medium text-slate-700"
                >
                  Workspace Name
                </label>
                <input
                  id="new-ws-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Acme Platform Engineering"
                  className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="new-ws-type"
                  className="block text-sm font-medium text-slate-700"
                >
                  Workspace Type
                </label>
                <select
                  id="new-ws-type"
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as WorkspaceType)}
                  className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                >
                  <option value="organization">Organization (Team &amp; RBAC)</option>
                  <option value="personal">Personal (Single Owner)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="new-ws-usecase"
                  className="block text-sm font-medium text-slate-700"
                >
                  Use Case
                </label>
                <select
                  id="new-ws-usecase"
                  value={newUseCase}
                  onChange={(e) => setNewUseCase(e.target.value as WorkspaceUseCase)}
                  className="mt-1.5 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                >
                  {USE_CASES.map((uc) => (
                    <option key={uc.value} value={uc.value}>
                      {uc.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={creating}
                className="flex w-full min-h-[42px] items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{creating ? 'Creating...' : 'Create Workspace'}</span>
              </button>
            </form>
          </div>
        </section>
      </div>

      <section className="space-y-4" aria-labelledby="members-section-heading">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 id="members-section-heading" className="text-base font-semibold text-slate-900">
              Members of {activeWorkspace.name}
            </h2>
            <p className="text-xs text-slate-500">
              {activeWorkspace.workspaceType === 'personal'
                ? 'Personal workspaces have a single owner and cannot invite external members.'
                : 'Organization members inherit only the permissions explicitly assigned to their workspace role.'}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          {loadingMembers ? (
            <div className="p-6 text-sm text-slate-500">Loading workspace members...</div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Member</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {members.map((member) => {
                  const isOwner =
                    member.role === 'workspace_owner' || member.role === 'personal_owner';
                  const isSelf = member.userId === user.id;
                  return (
                    <tr key={member.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {member.displayName} {isSelf ? '(You)' : ''}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">{member.email}</td>
                      <td className="px-4 py-3">
                        {canManageMembers && !isOwner && !isSelf ? (
                          <select
                            aria-label={`Role for ${member.displayName}`}
                            value={member.role}
                            onChange={(e) =>
                              handleRoleChange(member.id, e.target.value as WorkspaceRole)
                            }
                            className="min-h-[34px] rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800"
                          >
                            {INVITE_ROLES.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs font-medium text-slate-700">
                            {member.role.replace('_', ' ')}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canManageMembers && !isOwner && !isSelf ? (
                          <button
                            type="button"
                            onClick={() => setMemberToRemove(member)}
                            aria-label={`Remove ${member.displayName}`}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {canManageMembers && (
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Invite Team Member</h3>
            <form onSubmit={handleInviteMember} className="grid gap-3 sm:grid-cols-12">
              <div className="sm:col-span-6">
                <label htmlFor="invite-email" className="block text-xs font-medium text-slate-600">
                  Collaborator Email
                </label>
                <input
                  id="invite-email"
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@company.com"
                  className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="invite-role" className="block text-xs font-medium text-slate-600">
                  Assigned Role
                </label>
                <select
                  id="invite-role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                  className="mt-1 w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                >
                  {INVITE_ROLES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3 flex items-end">
                <button
                  type="submit"
                  disabled={inviting}
                  className="flex w-full min-h-[40px] items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60 whitespace-nowrap"
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  <span>{inviting ? 'Sending...' : 'Send Invite'}</span>
                </button>
              </div>
            </form>

            {latestInviteCode && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
                <p className="font-semibold">One-Time Invitation Token (share securely with invitee):</p>
                <p className="mt-1 break-all font-mono">{latestInviteCode}</p>
              </div>
            )}

            {invitations.length > 0 && (
              <div className="pt-2">
                <h4 className="text-xs font-medium text-slate-500">Invitation History</h4>
                <ul className="mt-2 divide-y divide-slate-100 text-xs">
                  {invitations.map((inv) => (
                    <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="font-mono text-slate-700">{inv.invitedEmail}</span>
                      <span className="text-slate-500">
                        {inv.role.replace('_', ' ')} · Status: {inv.status}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(memberToRemove)}
        title="Remove Workspace Member"
        description={
          memberToRemove
            ? `Removing ${memberToRemove.displayName} (${memberToRemove.email}) immediately revokes their access to ${activeWorkspace.name} and clears their active workspace context.`
            : ''
        }
        confirmLabel="Remove Member"
        busy={removing}
        onConfirm={confirmRemoveMember}
        onCancel={() => setMemberToRemove(null)}
      />
    </div>
  );
}
