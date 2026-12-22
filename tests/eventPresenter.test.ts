import assert from 'assert';
import { evenHubEventFromJson, validateEvenHubPageContainerMenu } from '@evenrealities/even_hub_sdk';
import { handleEvenHubEvent } from '../src/presenter/eventPresenter';
import spotifyPresenter from '../src/presenter/spotifyPresenter';
import { storage } from '../src/utils/storage';
import { buildContainerConfig } from '../src/view/GlassesView';

async function runTests() {
    console.log('Starting EventPresenter Tests...\n');

    const calls: string[] = [];
    const stored: Record<string, string> = {};
    const originalBack = spotifyPresenter.song_back;
    const originalPausePlay = spotifyPresenter.song_pauseplay;
    const originalForward = spotifyPresenter.song_forward;
    const originalSupports = spotifyPresenter.supportsPlaybackControl;
    const originalEnablePlaybackControls = spotifyPresenter.enablePlaybackControls;
    const originalStorageSetItem = storage.setItem;
    const originalStorageGetItem = storage.getItem;

    spotifyPresenter.song_back = () => { calls.push('back'); };
    spotifyPresenter.song_pauseplay = () => { calls.push('pauseplay'); };
    spotifyPresenter.song_forward = () => { calls.push('forward'); };
    spotifyPresenter.supportsPlaybackControl = () => true;
    spotifyPresenter.enablePlaybackControls = true;
    storage.setItem = async (key: string, value: string) => {
        stored[key] = value;
    };
    storage.getItem = async (key: string) => stored[key] ?? null;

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

        // 8. Ignored when enablePlaybackControls is false even if source supports it
        calls.length = 0;
        spotifyPresenter.supportsPlaybackControl = () => true;
        spotifyPresenter.enablePlaybackControls = false;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'listEvent',
            jsonData: { containerID: 2, containerName: 'buttons', currentSelectItemIndex: 1 },
        }));
        assert.deepStrictEqual(calls, []);

        // 9. Menu item 3 toggles enablePlaybackControls when supported
        spotifyPresenter.enablePlaybackControls = true;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'menuItemClickEvent',
            jsonData: { itemID: 3 },
        }));
        assert.strictEqual(spotifyPresenter.enablePlaybackControls, false);
        assert.strictEqual(stored['enable_playback_controls'], 'false');

        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'menuItemClickEvent',
            jsonData: { itemID: 3 },
        }));
        assert.strictEqual(spotifyPresenter.enablePlaybackControls, true);
        assert.strictEqual(stored['enable_playback_controls'], 'true');

        // 10. Menu item 3 and togglePlaybackControls do NOT flip enablePlaybackControls when unsupported
        delete stored['enable_playback_controls'];
        spotifyPresenter.supportsPlaybackControl = () => false;
        spotifyPresenter.enablePlaybackControls = true;
        await handleEvenHubEvent(evenHubEventFromJson({
            type: 'menuItemClickEvent',
            jsonData: { itemID: 3 },
        }));
        assert.strictEqual(spotifyPresenter.enablePlaybackControls, true);
        assert.strictEqual(stored['enable_playback_controls'], undefined);

        spotifyPresenter.enablePlaybackControls = false;
        await spotifyPresenter.togglePlaybackControls();
        assert.strictEqual(spotifyPresenter.enablePlaybackControls, false);
        assert.strictEqual(stored['enable_playback_controls'], undefined);

        // 11. GlassesView menu items & layout config
        const enabledConfig = buildContainerConfig('song', 'bar', true, false, true);
        assert.strictEqual(enabledConfig.containerTotalNum, 4);
        assert.strictEqual(enabledConfig.listObject.length, 1);
        assert.deepStrictEqual(
            enabledConfig.menuObject.menuItems?.map(item => ({ id: item.itemID, name: item.itemName })),
            [
                { id: 1, name: 'Enter Mini mode' },
                { id: 3, name: 'Disable playback controls' },
            ],
        );
        assert.strictEqual(validateEvenHubPageContainerMenu(enabledConfig.menuObject).valid, true);

        const disabledConfig = buildContainerConfig('song', 'bar', false, false, true);
        assert.strictEqual(disabledConfig.containerTotalNum, 3);
        assert.strictEqual(disabledConfig.listObject.length, 0);
        assert.deepStrictEqual(
            disabledConfig.menuObject.menuItems?.map(item => ({ id: item.itemID, name: item.itemName })),
            [
                { id: 1, name: 'Enter Mini mode' },
                { id: 3, name: 'Enable playback controls' },
            ],
        );
        assert.strictEqual(validateEvenHubPageContainerMenu(disabledConfig.menuObject).valid, true);

        const unsupportedConfig = buildContainerConfig('song', 'bar', false, false, false);
        assert.strictEqual(unsupportedConfig.containerTotalNum, 3);
        assert.strictEqual(unsupportedConfig.listObject.length, 0);
        assert.deepStrictEqual(
            unsupportedConfig.menuObject.menuItems?.map(item => ({ id: item.itemID, name: item.itemName })),
            [
                { id: 1, name: 'Enter Mini mode' },
            ],
        );
        assert.strictEqual(validateEvenHubPageContainerMenu(unsupportedConfig.menuObject).valid, true);

        const miniConfig = buildContainerConfig('song', 'lyrics', true, true, true);
        assert.deepStrictEqual(
            miniConfig.menuObject.menuItems?.map(item => ({ id: item.itemID, name: item.itemName })),
            [
                { id: 2, name: 'Exit Mini mode' },
            ],
        );
        assert.strictEqual(validateEvenHubPageContainerMenu(miniConfig.menuObject).valid, true);

        console.log('All EventPresenter tests passed!');
    } finally {
        spotifyPresenter.song_back = originalBack;
        spotifyPresenter.song_pauseplay = originalPausePlay;
        spotifyPresenter.song_forward = originalForward;
        spotifyPresenter.supportsPlaybackControl = originalSupports;
        spotifyPresenter.enablePlaybackControls = originalEnablePlaybackControls;
        storage.setItem = originalStorageSetItem;
        storage.getItem = originalStorageGetItem;
    }
}

runTests().catch(err => {
    console.error(err);
    process.exit(1);
});
