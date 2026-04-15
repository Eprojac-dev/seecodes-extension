import { TaskSession } from '../../session';
import { TaiDocument } from '../document';

export class ReviewController {
    public async handleRunReview(session: TaskSession, doc: TaiDocument, payload: { diffText: string }): Promise<void> {
        // This is a stub for the Review Controller.
        // It would capture the diff, prepare the review prompt, and execute the task.
        await new Promise(r => setTimeout(r, 100));
    }
}
