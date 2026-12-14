export function runAsyncCallback(task: () => Promise<unknown>): void {
    void task().catch(error => {
        console.error('[StoryLine] Async callback failed:', error);
    });
}