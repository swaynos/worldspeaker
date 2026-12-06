package org.worldspeaker.bootstrap;

/** Identity check between the authenticated command issuer and a derived source's effective entity. */
public final class CommandSourceOutputProvenance {
    private CommandSourceOutputProvenance() {}

    /**
     * The caller first verifies the retained CommandSource belongs to the packet-authenticated issuer.
     * A derived source's substituted effective entity must still be that exact issuer.
     */
    public static boolean outputIsCurrentEntity(Object commandOutput, Object currentEntity) {
        return commandOutput != null && commandOutput == currentEntity;
    }
}
