import { useEffect } from 'react';
import { useStore } from '../../context/StoreContext';
import { get, set } from 'idb-keyval';
import { toIsoString } from '../../utils';
import { buildAuthGeminiHeaders, normalizeGeminiModelId, parseGeminiResponse } from '../../utils/aiClient';
import type { ChatSession } from './ChatSidebar';

export const useProactiveAI = () => {
    const { settings, tasks, updateSettings, userName, getProgress, userId } = useStore();

    useEffect(() => {
        const checkProactive = async () => {
            const todayIso = toIsoString(new Date());
            const checkStorageKey = `parsaplan_last_proactive_check_${userId || 'parsaplan_local_user'}`;
            const lastCheck = localStorage.getItem(checkStorageKey);

            if (lastCheck === todayIso) return; // Already checked today

            const activeModel = normalizeGeminiModelId(settings.geminiModel);

            // Only run if user is active and has done something
            if (tasks.filter(t => t.isCompleted).length === 0) return;

            // Analyze recent test stats
            const recentTasks = tasks.filter(t => t.date <= todayIso && t.date >= toIsoString(new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)));
            const tasksWithStats = recentTasks.filter(t => t.testStats && t.testStats.total > 0);

            let promptContext = `
            Today's Date: ${todayIso}
            User Name: ${userName}
            Overall Progress: ${getProgress()}%
            `;

            if (tasksWithStats.length > 0) {
                promptContext += `\nRecent Test Stats:\n`;
                tasksWithStats.forEach(t => {
                    if (t.testStats) {
                        const pct = Math.round((t.testStats.correct / t.testStats.total) * 100);
                        promptContext += `- Topic: ${t.topic} (${t.subject}), Score: ${pct}% (${t.testStats.correct}/${t.testStats.total})\n`;
                    }
                });
            } else {
                const overdue = tasks.filter(t => t.date < todayIso && !t.isCompleted).length;
                promptContext += `\nOverdue Tasks: ${overdue}\n`;
                if (overdue < 3) return; // Not interesting enough to bother if no test stats and few overdue
            }

            try {
                const headers = await buildAuthGeminiHeaders();
                const res = await fetch('/api/gemini/generate', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        intent: 'proactive_nudge',
                        prompt: promptContext.trim(),
                        context: {
                            userName: userName || 'دوست من',
                            todayIso,
                        },
                        model: activeModel,
                    }),
                });

                const data = await parseGeminiResponse(res);
                const responseText = (data?.text || '').trim();

                if (responseText !== 'IGNORE' && responseText.length > 5) {
                    await sendProactiveMessage(responseText, userId);
                    updateSettings({ hasUnreadAiMessage: true });
                }

                localStorage.setItem(checkStorageKey, todayIso);
            } catch (error) {
                console.error("Proactive AI Check Failed:", error);
            }
        };

        const t = setTimeout(checkProactive, 5000); // Wait 5s before running so we don't block initial load
        return () => clearTimeout(t);
    }, [settings.geminiModel, tasks, userId]);
};

async function sendProactiveMessage(text: string, userId?: string) {
    try {
        const storageKey = `gemini_chat_sessions_${userId || 'parsaplan_local_user'}`;
        let savedSessions = await get<ChatSession[]>(storageKey);
        if (!savedSessions) {
            const legacy = await get('gemini_chat_sessions');
            if (legacy) {
                savedSessions = legacy;
            } else {
                const localRaw = localStorage.getItem(storageKey) || localStorage.getItem('gemini_chat_sessions');
                if (localRaw) savedSessions = JSON.parse(localRaw);
                else savedSessions = [];
            }
        }

        let session;
        if (savedSessions && savedSessions.length > 0) {
            session = savedSessions[0];
        } else {
            session = {
                id: crypto.randomUUID(),
                title: 'دستیار پیش‌قدم',
                messages: [],
                timestamp: Date.now()
            };
            savedSessions = [session];
        }

        const newMsg = {
            id: crypto.randomUUID(),
            text: text,
            sender: 'ai',
            timestamp: new Date()
        };

        session.messages.push(newMsg);
        session.timestamp = Date.now();

        await set(storageKey, savedSessions);
    } catch (e) {
        console.error("Failed to inject proactive message", e);
    }
}
