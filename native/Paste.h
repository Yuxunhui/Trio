#pragma once
#include <stdbool.h>

typedef enum { PasteWait, PasteSend, PasteCancel } PasteAction;

// A foreground transition can take several frames. Never retry a posted key.
static inline PasteAction pasteAction(bool valid, bool targetFront, bool otherFront,
                                      bool stable, bool expired) {
    if (!valid || otherFront || expired) return PasteCancel;
    return targetFront && stable ? PasteSend : PasteWait;
}
