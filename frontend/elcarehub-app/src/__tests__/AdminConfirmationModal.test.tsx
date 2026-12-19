import React, { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { AdminConfirmationModal } from "@/components/AdminConfirmationModal";

describe("AdminConfirmationModal", () => {
  const defaultProps = {
    isOpen: true,
    onClose: jest.fn(),
    onConfirm: jest.fn(),
    title: "Test Action",
    actionDescription: "Are you sure you want to do this?",
    consequences: ["Bad things will happen", "You will lose money"],
  };

  it("should not render when closed", () => {
    render(<AdminConfirmationModal {...defaultProps} isOpen={false} />);
    expect(screen.queryByText("Test Action")).not.toBeInTheDocument();
  });

  it("should render title and description when open", () => {
    render(<AdminConfirmationModal {...defaultProps} />);
    expect(screen.getByText("Test Action")).toBeInTheDocument();
    expect(screen.getByText("Are you sure you want to do this?")).toBeInTheDocument();
  });

  it("should render consequences", () => {
    render(<AdminConfirmationModal {...defaultProps} />);
    expect(screen.getByText("Bad things will happen")).toBeInTheDocument();
    expect(screen.getByText("You will lose money")).toBeInTheDocument();
  });

  it("should call onConfirm when confirm button is clicked", () => {
    render(<AdminConfirmationModal {...defaultProps} />);
    fireEvent.click(screen.getByText("Confirm Action"));
    expect(defaultProps.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("should call onClose when cancel button is clicked", () => {
    render(<AdminConfirmationModal {...defaultProps} />);
    fireEvent.click(screen.getByText("Cancel"));
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
  });

  it("identifies the artist and does not confirm when canceled", () => {
    const artistIdentifier = "GABCDEF1...WXYZ89";
    const onClose = jest.fn();
    const onConfirm = jest.fn();
    render(
      <AdminConfirmationModal
        {...defaultProps}
        onClose={onClose}
        onConfirm={onConfirm}
        title="Revoke Artist"
        actionDescription={`Removing permissions for artist ${artistIdentifier}.`}
      />
    );

    expect(
      screen.getByText(`Removing permissions for artist ${artistIdentifier}.`)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("should show loading state when isProcessing is true", () => {
    render(<AdminConfirmationModal {...defaultProps} isProcessing={true} />);
    expect(screen.getByText("Processing...")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /processing/i })).toBeDisabled();
  });

  it("should call onClose and not onConfirm when Escape is pressed", () => {
    const onClose = jest.fn();
    const onConfirm = jest.fn();
    render(
      <AdminConfirmationModal
        {...defaultProps}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("should not dismiss on Escape when isProcessing is true", () => {
    const onClose = jest.fn();
    render(
      <AdminConfirmationModal
        {...defaultProps}
        onClose={onClose}
        isProcessing={true}
      />
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("should return focus to the triggering control after Escape dismissal", () => {
    const ControlledModal = () => {
      const [isOpen, setIsOpen] = useState(false);
      return (
        <div>
          <button data-testid="open-btn" onClick={() => setIsOpen(true)}>
            Open
          </button>
          <AdminConfirmationModal
            {...defaultProps}
            isOpen={isOpen}
            onClose={() => setIsOpen(false)}
            onConfirm={() => {}}
          />
        </div>
      );
    };

    render(<ControlledModal />);
    const triggerBtn = screen.getByTestId("open-btn");
    triggerBtn.focus();
    fireEvent.click(triggerBtn);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(document.activeElement).toBe(triggerBtn);
  });

  it("renders explicit text severity label, affected resource, cancel wording, and receipt-safe footer (Issue #1249)", () => {
    render(
      <AdminConfirmationModal
        {...defaultProps}
        title="Withdraw Offer"
        affectedResource="Offer #12 on Listing #4 (5 XLM)"
        cancelText="Keep Offer"
        variant="danger"
        walletStatusNote="Wallet prompt was closed. Your offer remains pending on-chain."
      />
    );

    expect(screen.getByTestId("confirmation-severity-label")).toHaveTextContent(
      /irreversible on-chain action/i
    );
    expect(screen.getByTestId("confirmation-affected-resource")).toHaveTextContent(
      "Offer #12 on Listing #4 (5 XLM)"
    );
    expect(screen.getByRole("button", { name: "Keep Offer" })).toBeInTheDocument();
    expect(screen.getByTestId("confirmation-wallet-note")).toHaveTextContent(
      /wallet prompt was closed/i
    );
    expect(screen.getByText(/only after Stellar ledger confirmation/i)).toBeInTheDocument();
  });
});
