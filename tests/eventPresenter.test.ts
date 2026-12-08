import assert from 'assert';
import { evenHubEventFromJson } from '@evenrealities/even_hub_sdk';
import { handleEvenHubEvent } from '../src/presenter/eventPresenter';
import spotifyPresenter from '../src/presenter/spotifyPresenter';

async function runTests() {
    console.log('Starting EventPresenter Tests...\n');

    const calls: string[] = [];
    const originalBack = spotifyPresenter.song_back;
    const originalPausePlay = spotifyPresenter.song_pauseplay;
    const originalForward = spotifyPresenter.song_forward;
    const originalSupports = spotifyPresenter.supportsPlaybackControl;

    spotifyPresenter.song_back = () => { calls.push('back'); };
    spotifyPresenter.song_pauseplay = () => { calls.push('pauseplay'); };
    spotifyPresenter.song_forward = () => { calls.push('forward'); };
    spotifyPresenter.supportsPlaybackControl = () => true;

    try {
        // 1. Named previous button with zero index omitted (protobuf default)
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: {
                containerID: 2,
                containerName: 'buttons',
                currentSelectItemName: '◁◁',
            },
        }));
        assert.deepStrictEqual(calls, ['back']);

        // 2. Protobuf zero-value omission with missing/empty item name for first item (index 0 -> undefined)
        calls.length = 0;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: {
                containerID: 2,
                containerName: 'buttons',
            },
        }));
        assert.deepStrictEqual(calls, ['back']);

        // 3. Empty string item name with undefined index (first item)
        calls.length = 0;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: {
                containerID: 2,
                containerName: 'buttons',
                currentSelectItemName: '',
            },
        }));
        assert.deepStrictEqual(calls, ['back']);

        // 4. Missing containerName with containerID 2 and omitted index 0
        calls.length = 0;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: {
                containerID: 2,
            },
        }));
        assert.deepStrictEqual(calls, ['back']);

        // 5. Named play/pause (with leading whitespace) and next buttons
        calls.length = 0;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: {
                containerID: 2,
                containerName: 'buttons',
                currentSelectItemName: ' ▷ll',
                currentSelectItemIndex: 1,
            },
        }));
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: {
                containerID: 2,
                containerName: 'buttons',
                currentSelectItemName: '▷▷',
                currentSelectItemIndex: 2,
            },
        }));
        assert.deepStrictEqual(calls, ['pauseplay', 'forward']);

        // 6. Numeric index fallback for 0, 1, 2, 3
        calls.length = 0;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: { containerID: 2, containerName: 'buttons', currentSelectItemIndex: 0 },
        }));
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: { containerID: 2, containerName: 'buttons', currentSelectItemIndex: 1 },
        }));
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: { containerID: 2, containerName: 'buttons', currentSelectItemIndex: 2 },
        }));
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: { containerID: 2, containerName: 'buttons', currentSelectItemIndex: 3 },
        }));
        assert.deepStrictEqual(calls, ['back', 'pauseplay', 'forward', 'back']);

        // 7. Ignored when playback control is unsupported
        calls.length = 0;
        spotifyPresenter.supportsPlaybackControl = () => false;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: { containerID: 2, containerName: 'buttons' },
        }));
        assert.deepStrictEqual(calls, []);

        console.log('All EventPresenter tests passed!');
    } finally {
        spotifyPresenter.song_back = originalBack;
        spotifyPresenter.song_pauseplay = originalPausePlay;
        spotifyPresenter.song_forward = originalForward;
        spotifyPresenter.supportsPlaybackControl = originalSupports;
    }
}

runTests().catch(err => {
    console.error(err);
    process.exit(1);
});
