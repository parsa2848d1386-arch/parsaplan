import {
    addDoc,
    collection,
    deleteDoc,
    doc,
    Firestore,
    getDoc,
    getDocs,
    increment,
    limit,
    onSnapshot,
    orderBy,
    query,
    setDoc,
    updateDoc,
    where,
} from 'firebase/firestore';
import { LiveRoomInfo, LiveRoomMessage, LiveRoomPeer, LiveRoomPresenceStatus } from '../types';
import { ApiResponse, backendCache, normalizeBackendError, withApiEnvelope } from './backendApi';

export interface PublicLiveCabinSession {
    id: string;
    userName: string;
    subject: string;
    topic: string;
    startedAt: number;
    lastPing: number;
}

export interface CreateRoomInput {
    creatorId: string;
    creatorName: string;
    name: string;
    category?: string;
    description?: string;
    targetHours?: number;
    maxMembers?: number;
    isPublic?: boolean;
}

const MAX_REALISTIC_DAILY_STUDY_SECONDS = 16 * 3600; // 57,600s (16h/day cap)

export function generateRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const maxUnbiased = 256 - (256 % chars.length);
    if (typeof globalThis.crypto === 'undefined' || typeof globalThis.crypto.getRandomValues !== 'function') {
        throw new Error('CSPRNG_UNAVAILABLE');
    }
    let code = '';
    const buf = new Uint8Array(16);
    while (code.length < 6) {
        globalThis.crypto.getRandomValues(buf);
        for (let i = 0; i < buf.length && code.length < 6; i++) {
            if (buf[i] < maxUnbiased) {
                code += chars.charAt(buf[i] % chars.length);
            }
        }
    }
    return code;
}

class LiveRoomService {
    // --- PUBLIC CABINS (Bounded & Indexed Leaderboard Live Sessions) ---
    subscribePublicCabins(
        db: Firestore,
        onUpdate: (sessions: PublicLiveCabinSession[]) => void,
        onError?: (err: unknown) => void
    ): () => void {
        const ref = collection(db, 'liveSessions');
        const q = query(ref, orderBy('lastPing', 'desc'), limit(50));
        return onSnapshot(
            q,
            (snapshot) => {
                const now = Date.now();
                const list: PublicLiveCabinSession[] = [];
                snapshot.forEach((docSnap) => {
                    const data = docSnap.data() as PublicLiveCabinSession;
                    if (now - (data.lastPing || 0) < 600_000) {
                        list.push(data);
                    }
                });
                onUpdate(list.sort((a, b) => b.startedAt - a.startedAt));
            },
            (err) => onError?.(err)
        );
    }

    async joinPublicCabin(db: Firestore, session: PublicLiveCabinSession): Promise<void> {
        await setDoc(doc(db, 'liveSessions', session.id), session);
    }

    async pingPublicCabin(db: Firestore, uid: string): Promise<void> {
        await setDoc(doc(db, 'liveSessions', uid), { lastPing: Date.now() }, { merge: true });
    }

    async leavePublicCabin(db: Firestore, uid: string): Promise<void> {
        await deleteDoc(doc(db, 'liveSessions', uid));
    }

    // --- YPT-STYLE STUDY ROOMS (study_rooms/{roomCode}) ---
    async createGroupRoom(
        db: Firestore,
        creatorIdOrInput: string | CreateRoomInput,
        creatorNameArg?: string,
        roomNameArg?: string
    ): Promise<LiveRoomInfo> {
        const input: CreateRoomInput =
            typeof creatorIdOrInput === 'string'
                ? {
                      creatorId: creatorIdOrInput,
                      creatorName: creatorNameArg || 'کاربر',
                      name: roomNameArg || `اتاق تمرکز ${creatorNameArg || 'هم‌پا'}`,
                      category: 'عمومی و زندگی',
                      targetHours: 4,
                      maxMembers: 25,
                      isPublic: true,
                  }
                : creatorIdOrInput;

        const code = generateRoomCode();
        const safeName = (input.name || `اتاق تمرکز ${input.creatorName || 'هم‌پا'}`).trim().slice(0, 80);
        const info: LiveRoomInfo = {
            id: code,
            code,
            name: safeName,
            creatorId: input.creatorId,
            creatorName: (input.creatorName || 'کاربر').trim().slice(0, 40),
            category: input.category || 'عمومی و زندگی',
            description: (input.description || '').trim().slice(0, 160),
            targetHours: Math.min(16, Math.max(1, Number(input.targetHours) || 4)),
            maxMembers: Math.min(200, Math.max(2, Math.round(Number(input.maxMembers) || 25))),
            isPublic: input.isPublic ?? true,
            chatEnabled: true,
            dailyMessageQuota: 20,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };

        await setDoc(doc(db, 'study_rooms', code), info);
        backendCache.invalidate('ypt_rooms_');
        return info;
    }

    async createRoomSafe(db: Firestore, input: CreateRoomInput): Promise<ApiResponse<LiveRoomInfo>> {
        if (!backendCache.canProceed(`create_room_${input.creatorId}`, 3000)) {
            return {
                ok: false,
                error: { code: 'rate-limited', message: 'لطفاً چند ثانیه صبر کنید', retryable: true },
            };
        }
        return withApiEnvelope(() => this.createGroupRoom(db, input));
    }

    /**
     * Lists public YPT study rooms with SWR caching and graceful fallback if composite index isn't deployed yet.
     */
    async listPublicRooms(
        db: Firestore,
        category?: string,
        forceRefresh = false
    ): Promise<ApiResponse<LiveRoomInfo[]>> {
        return withApiEnvelope(async () => {
            const { data } = await backendCache.getOrFetch(
                'ypt_rooms_public_list',
                30_000,
                async () => {
                    const roomsRef = collection(db, 'study_rooms');
                    let rooms: LiveRoomInfo[] = [];
                    try {
                        const q = query(
                            roomsRef,
                            where('isPublic', '==', true),
                            orderBy('createdAt', 'desc'),
                            limit(24)
                        );
                        const snap = await getDocs(q);
                        snap.forEach((d) => rooms.push(this.normalizeRoom(d.id, d.data())));
                    } catch {
                        // Graceful fallback keeping isPublic filter aligned with strict Firestore list rules
                        const fallbackQ = query(roomsRef, where('isPublic', '==', true), limit(35));
                        const snap = await getDocs(fallbackQ);
                        snap.forEach((d) => {
                            rooms.push(this.normalizeRoom(d.id, d.data()));
                        });
                        rooms.sort((a, b) => b.createdAt - a.createdAt);
                    }
                    return rooms;
                },
                forceRefresh
            );

            if (category && category !== 'همه') {
                return data.filter((r) => r.category === category);
            }
            return data;
        });
    }

    private normalizeRoom(docId: string, raw: Record<string, unknown>): LiveRoomInfo {
        return {
            id: String(raw.id || docId),
            code: String(raw.code || docId).toUpperCase(),
            name: String(raw.name || 'اتاق مطالعه'),
            creatorId: String(raw.creatorId || ''),
            creatorName: raw.creatorName ? String(raw.creatorName) : undefined,
            category: String(raw.category || 'عمومی و زندگی'),
            description: raw.description ? String(raw.description) : undefined,
            targetHours: Number(raw.targetHours || 4),
            maxMembers: Number(raw.maxMembers || 25),
            isPublic: raw.isPublic !== false,
            chatEnabled: raw.chatEnabled !== false,
            dailyMessageQuota: Number(raw.dailyMessageQuota || 20),
            createdAt: Number(raw.createdAt || Date.now()),
            updatedAt: Number(raw.updatedAt || raw.createdAt || Date.now()),
        };
    }

    async getGroupRoom(db: Firestore, rawCode: string): Promise<LiveRoomInfo | null> {
        const code = rawCode.trim().toUpperCase();
        if (!code) return null;
        const snap = await getDoc(doc(db, 'study_rooms', code));
        if (!snap.exists()) return null;
        return this.normalizeRoom(snap.id, snap.data());
    }

    async deleteGroupRoom(db: Firestore, roomCode: string): Promise<ApiResponse<void>> {
        const code = roomCode.trim().toUpperCase();
        return withApiEnvelope(async () => {
            await deleteDoc(doc(db, 'study_rooms', code));
            backendCache.invalidate('ypt_rooms_');
        });
    }

    private buildPresenceUpdatePayload(
        peer: Omit<LiveRoomPeer, 'cheersReceived'> & { cheersReceived?: number }
    ): Omit<LiveRoomPeer, 'cheersReceived'> {
        return {
            uid: peer.uid,
            displayName: (peer.displayName || 'کاربر').trim().slice(0, 60),
            avatar: peer.avatar || '🎓',
            status: peer.status,
            ...(peer.activeSubject !== undefined ? { activeSubject: peer.activeSubject } : {}),
            ...(peer.activeTopic !== undefined ? { activeTopic: peer.activeTopic } : {}),
            elapsedSeconds: Math.max(0, Math.round(Number(peer.elapsedSeconds) || 0)),
            dailyStudySeconds: Math.min(
                MAX_REALISTIC_DAILY_STUDY_SECONDS,
                Math.max(0, Math.round(Number(peer.dailyStudySeconds) || 0))
            ),
            lastPing: Number(peer.lastPing) || Date.now(),
        };
    }

    async upsertMemberPresence(
        db: Firestore,
        roomCode: string,
        peer: Omit<LiveRoomPeer, 'cheersReceived'> & { cheersReceived?: number }
    ): Promise<void> {
        const code = roomCode.trim().toUpperCase();
        const memberRef = doc(db, 'study_rooms', code, 'members', peer.uid);
        const updatePayload = this.buildPresenceUpdatePayload(peer);

        // Firestore rules forbid owners from modifying cheersReceived / lastCheerAt on updates.
        // Only initialize cheersReceived: 0 when creating the member document for the first time.
        const existingSnap = await getDoc(memberRef);
        if (existingSnap.exists()) {
            await updateDoc(memberRef, updatePayload as Record<string, unknown>);
        } else {
            const createPayload: LiveRoomPeer = {
                ...updatePayload,
                cheersReceived: 0,
            };
            await setDoc(memberRef, createPayload);
        }
    }

    async heartbeatMemberPresence(
        db: Firestore,
        roomCode: string,
        peer: Omit<LiveRoomPeer, 'cheersReceived'>
    ): Promise<void> {
        const code = roomCode.trim().toUpperCase();
        const memberRef = doc(db, 'study_rooms', code, 'members', peer.uid);
        const updatePayload = this.buildPresenceUpdatePayload(peer);
        try {
            // Fast path: 0 extra reads; never touches cheersReceived or lastCheerAt
            await updateDoc(memberRef, updatePayload as Record<string, unknown>);
        } catch (err: unknown) {
            const codeStr =
                typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: string }).code) : '';
            const msg = err instanceof Error ? err.message : String(err || '');
            if (codeStr.includes('not-found') || msg.includes('No document to update')) {
                const createPayload: LiveRoomPeer = {
                    ...updatePayload,
                    cheersReceived: 0,
                };
                await setDoc(memberRef, createPayload);
                return;
            }
            throw err;
        }
    }

    async updateMemberStatus(
        db: Firestore,
        roomCode: string,
        uid: string,
        status: LiveRoomPresenceStatus,
        activeSubject?: string,
        activeTopic?: string,
        elapsedSeconds?: number
    ): Promise<void> {
        const code = roomCode.trim().toUpperCase();
        try {
            // Use updateDoc so FocusContext status ticks NEVER create partial member docs
            // missing cheersReceived: 0 (which would break peer cheers under firestore.rules:287).
            await updateDoc(doc(db, 'study_rooms', code, 'members', uid), {
                uid,
                status,
                activeSubject: activeSubject || 'تمرکز آزاد',
                activeTopic: activeTopic || '',
                elapsedSeconds: Math.max(0, Math.round(Number(elapsedSeconds) || 0)),
                lastPing: Date.now(),
            });
        } catch (err: unknown) {
            const codeStr =
                typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: string }).code) : '';
            const msg = err instanceof Error ? err.message : String(err || '');
            if (codeStr.includes('not-found') || msg.includes('No document to update')) {
                return;
            }
            throw err;
        }
    }

    async leaveGroupRoom(db: Firestore, roomCode: string, uid: string): Promise<void> {
        const code = roomCode.trim().toUpperCase();
        await deleteDoc(doc(db, 'study_rooms', code, 'members', uid));
    }

    async sendCheer(db: Firestore, roomCode: string, targetUid: string): Promise<{ throttled: boolean }> {
        const code = roomCode.trim().toUpperCase();
        if (!backendCache.canProceed(`cheer_${code}_${targetUid}`, 1200)) {
            return { throttled: true };
        }
        await updateDoc(doc(db, 'study_rooms', code, 'members', targetUid), {
            cheersReceived: increment(1),
            lastCheerAt: Date.now(),
        });
        return { throttled: false };
    }

    async fetchRoomMembersOnce(db: Firestore, roomCode: string): Promise<LiveRoomPeer[]> {
        const code = roomCode.trim().toUpperCase();
        const q = query(
            collection(db, 'study_rooms', code, 'members'),
            orderBy('dailyStudySeconds', 'desc'),
            limit(100)
        );
        const snap = await getDocs(q);
        const now = Date.now();
        const peers: LiveRoomPeer[] = [];
        snap.forEach((d) => {
            const p = d.data() as LiveRoomPeer;
            if (now - (p.lastPing || 0) > 720_000) {
                peers.push({ ...p, status: 'OFFLINE' });
            } else {
                peers.push(p);
            }
        });
        peers.sort((a, b) => b.dailyStudySeconds - a.dailyStudySeconds);
        return peers;
    }

    async fetchRoomMessagesOnce(db: Firestore, roomCode: string): Promise<LiveRoomMessage[]> {
        const code = roomCode.trim().toUpperCase();
        const q = query(
            collection(db, 'study_rooms', code, 'messages'),
            orderBy('createdAt', 'asc'),
            limit(50)
        );
        const snap = await getDocs(q);
        const msgs: LiveRoomMessage[] = [];
        snap.forEach((d) => msgs.push({ ...(d.data() as LiveRoomMessage), id: d.id }));
        return msgs;
    }

    subscribeRoomMembers(
        db: Firestore,
        roomCode: string,
        onUpdate: (peers: LiveRoomPeer[]) => void,
        onError?: (err: unknown) => void
    ): () => void {
        const code = roomCode.trim().toUpperCase();
        const q = query(
            collection(db, 'study_rooms', code, 'members'),
            orderBy('dailyStudySeconds', 'desc'),
            limit(100)
        );
        return onSnapshot(
            q,
            (snap) => {
                const now = Date.now();
                const peers: LiveRoomPeer[] = [];
                snap.forEach((d) => {
                    const p = d.data() as LiveRoomPeer;
                    if (now - (p.lastPing || 0) > 720_000) {
                        peers.push({ ...p, status: 'OFFLINE' });
                    } else {
                        peers.push(p);
                    }
                });
                peers.sort((a, b) => b.dailyStudySeconds - a.dailyStudySeconds);
                onUpdate(peers);
            },
            (err) => {
                console.warn('[LiveRoomService] Room members listener:', normalizeBackendError(err).message);
                onError?.(err);
            }
        );
    }

    subscribeRoomMessages(
        db: Firestore,
        roomCode: string,
        onUpdate: (msgs: LiveRoomMessage[]) => void,
        onError?: (err: unknown) => void
    ): () => void {
        const code = roomCode.trim().toUpperCase();
        const q = query(
            collection(db, 'study_rooms', code, 'messages'),
            orderBy('createdAt', 'asc'),
            limit(50)
        );
        return onSnapshot(
            q,
            (snap) => {
                const msgs: LiveRoomMessage[] = [];
                snap.forEach((d) => msgs.push({ ...(d.data() as LiveRoomMessage), id: d.id }));
                onUpdate(msgs);
            },
            (err) => onError?.(err)
        );
    }

    private dailyRoomMessageCounts = new Map<string, number>();

    clearSessionState(): void {
        this.dailyRoomMessageCounts.clear();
        backendCache.invalidate('ypt_rooms_');
    }

    resetDailyMessageQuotasForTests(): void {
        this.dailyRoomMessageCounts.clear();
    }

    async sendRoomMessage(
        db: Firestore,
        roomCode: string,
        senderId: string,
        senderName: string,
        text: string,
        dailyMessageQuota = 20
    ): Promise<{ throttled: boolean; quotaExceeded?: boolean }> {
        const cleaned = text.trim().slice(0, 300);
        if (!cleaned) return { throttled: false };
        const code = roomCode.trim().toUpperCase();
        const dayKey = new Date().toISOString().slice(0, 10);
        const quotaKey = `${dayKey}:${code}:${senderId}`;
        const safeQuota = Math.max(1, Math.min(200, Math.floor(dailyMessageQuota || 20)));
        const usedToday = this.dailyRoomMessageCounts.get(quotaKey) || 0;
        if (usedToday >= safeQuota) {
            return { throttled: true, quotaExceeded: true };
        }
        if (!backendCache.canProceed(`msg_${code}_${senderId}`, 800)) {
            return { throttled: true };
        }
        await addDoc(collection(db, 'study_rooms', code, 'messages'), {
            senderId,
            senderName: (senderName || 'کاربر').trim().slice(0, 40),
            text: cleaned,
            createdAt: Date.now(),
        });
        this.dailyRoomMessageCounts.set(quotaKey, usedToday + 1);
        if (this.dailyRoomMessageCounts.size > 1000) {
            for (const k of this.dailyRoomMessageCounts.keys()) {
                if (!k.startsWith(dayKey)) this.dailyRoomMessageCounts.delete(k);
            }
        }
        return { throttled: false };
    }
}

export const liveRoomService = new LiveRoomService();
