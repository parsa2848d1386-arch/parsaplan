import React from 'react';
import { NotebookPen, Lock } from 'lucide-react';
import { useStore } from '../../context/StoreContext';
import { BlockNote } from '../../types';
import { BlockNoteEditor } from '../editor/BlockNoteEditor';
import { ModalSheet } from '../ui/ModalSheet';
import { toIsoString } from '../../utils';

interface InSessionScratchpadDrawerProps {
    isOpen: boolean;
    onClose: () => void;
    pinnedTaskId: string | null;
    subjectName: string;
}

export const InSessionScratchpadDrawer: React.FC<InSessionScratchpadDrawerProps> = ({
    isOpen,
    onClose,
    pinnedTaskId,
    subjectName,
}) => {
    const {
        tasks,
        updateTaskBlocks,
        dailyNotes,
        saveDailyNote,
        addFlashcard,
        showToast,
    } = useStore();

    const pinnedTask = pinnedTaskId ? tasks.find((t) => t.id === pinnedTaskId) : undefined;
    const todayKey = toIsoString(new Date());

    const handleTaskBlocksChange = (blocks: BlockNote[]) => {
        if (pinnedTask) {
            updateTaskBlocks(pinnedTask.id, blocks);
        }
    };

    const handleCreateCard = (front: string, back: string) => {
        addFlashcard({
            question: front,
            answer: back,
            subject: pinnedTask?.subject || subjectName || 'عمومی',
            topic: pinnedTask?.topic || '',
        });
    };

    return (
        <ModalSheet
            isOpen={isOpen}
            onClose={onClose}
            title="چرک‌نویس حین تمرکز"
            historyKey="focus-scratchpad"
            zIndexClass="z-[80]"
            maxWidthClass="max-w-lg"
            detents={['medium', 'large']}
            headerSlot={
                <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center shrink-0">
                        <NotebookPen size={16} />
                    </div>
                    <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-on-surface truncate">
                            چرک‌نویس حین تمرکز
                        </h3>
                        <p className="text-[11px] text-[var(--text-tertiary)] flex items-center gap-1 truncate">
                            <Lock size={9} className="text-emerald-500" />
                            ذخیره مستقیم بدون شکستن قفل تمرکز
                        </p>
                    </div>
                </div>
            }
        >
            <div className="p-5 space-y-5">
                {pinnedTask ? (
                    <div className="space-y-3">
                        <div className="p-3 rounded-2xl bg-[var(--bg-surface-2)] border border-[var(--border-subtle)]">
                            <div className="text-[11px] font-medium text-primary">متصل به تسک:</div>
                            <div className="text-xs font-semibold text-on-surface mt-0.5">
                                {pinnedTask.subject} — {pinnedTask.topic}
                            </div>
                        </div>
                        <BlockNoteEditor
                            blocks={pinnedTask.blocks || []}
                            onChange={handleTaskBlocksChange}
                            onCreateFlashcard={handleCreateCard}
                            compact
                        />
                    </div>
                ) : (
                    <div className="space-y-3">
                        <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/40 text-xs text-amber-800 dark:text-amber-300">
                            تسکی انتخاب نشده؛ یادداشت‌های شما در دفترچه روزانه امروز ({todayKey}) ذخیره می‌شود.
                        </div>
                        <textarea
                            rows={10}
                            value={dailyNotes[todayKey] || ''}
                            onChange={(e) => saveDailyNote(todayKey, e.target.value)}
                            placeholder="نکات سریع، فرمول‌ها یا سوالاتی که حین مطالعه به ذهنتان می‌رسد..."
                            className="w-full p-4 rounded-2xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm text-gray-800 dark:text-gray-100 outline-none focus:border-indigo-500 resize-none leading-relaxed"
                        />
                        <button
                            type="button"
                            onClick={() => {
                                const text = (dailyNotes[todayKey] || '').trim();
                                if (!text) {
                                    showToast('ابتدا متنی بنویسید', 'warning');
                                    return;
                                }
                                handleCreateCard(text.slice(0, 120), 'نکته جلسه مطالعه');
                            }}
                            className="w-full min-h-[44px] py-2.5 rounded-xl bg-orange-50 dark:bg-orange-950/30 text-orange-600 dark:text-orange-400 border border-orange-200 dark:border-orange-900/40 text-xs font-bold hover:bg-orange-100 transition cursor-pointer"
                        >
                            تبدیل متن فعلی به فلش‌کارت لایتنر
                        </button>
                    </div>
                )}
            </div>
        </ModalSheet>
    );
};
