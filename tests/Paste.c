#include <assert.h>
#include <stdbool.h>
#include "../native/Paste.h"

// One pending request, sampled every 25 ms. No system clipboard or key events.
typedef struct {
    bool previousTarget;
    PasteAction action;
    int sends;
} Request;

static void pollFront(Request *request, int ms, bool target, bool other, bool valid) {
    if (request->action != PasteWait) return;
    request->action = pasteAction(valid, target, other, request->previousTarget, ms >= 800);
    request->previousTarget = target;
    if (request->action == PasteSend) ++request->sends;
}

int main(void) {
    Request delayed = {.action = PasteWait};
    for (int ms = 0; ms <= 500; ms += 25) {
        pollFront(&delayed, ms, ms >= 250, false, true);
        assert(delayed.action == (ms < 275 ? PasteWait : PasteSend));
        assert(delayed.sends == (ms < 275 ? 0 : 1));
    }

    Request flicker = {.action = PasteWait};
    for (int ms = 0; ms < 800; ms += 25) {
        pollFront(&flicker, ms, ms % 50 == 25, false, true);
        assert(flicker.action == PasteWait);
    }
    // Even a second consecutive target sample is too late at the deadline.
    pollFront(&flicker, 800, true, false, true);
    assert(flicker.action == PasteCancel && flicker.sends == 0);

    Request switched = {.action = PasteWait};
    pollFront(&switched, 0, true, false, true);
    pollFront(&switched, 25, false, true, true);
    assert(switched.action == PasteCancel && switched.sends == 0);

    // A changed clipboard, new presentation, or terminated target wins over readiness.
    assert(pasteAction(false, true, false, true, false) == PasteCancel);
    assert(pasteAction(true, true, true, true, false) == PasteCancel);
    assert(pasteAction(true, false, false, false, true) == PasteCancel);
    return 0;
}
