// Build with only the exact-binding worker's synthetic adapter on the include path.
#define md_tree fixture_tree
#define md_send fixture_send
#include "fake.c"
#undef md_tree
#undef md_send
#include <unistd.h>

int32_t md_tree(md_session *session, char *out, uint32_t capacity, uint32_t *used) {
    (void)session;
    const char button[] = "[{\"role\":\"button\",\"name\":\"Go\"}]";
    *used = sizeof button - 1;
    if (capacity < *used) return MD_UNMET;
    memcpy(out, button, *used);
    return MD_OK;
}

int32_t md_send(md_session *session, uint64_t generation, int32_t op, const char *role,
                const char *name, const char *value, int32_t x, int32_t y, int32_t dx, int32_t dy) {
    int32_t result = fixture_send(session, generation, op, role, name, value, x, y, dx, dy);
    if (result == MD_OK) {
        fputs("sent\n", stderr);
        fflush(stderr);
        if (getenv("HOLD_RECEIPT")) pause();
        if (getenv("DROP_RECEIPT")) _Exit(1);
    }
    return result;
}
